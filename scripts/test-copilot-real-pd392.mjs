import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

// The parts of the pointer's real operation (PD-392) that do not need a layout: the history group that makes a turn one undo step, and the
// turn flow that splits a response between the real controls and the internal path. What the pointer does to real elements is measured in a
// real WebKit (`scripts/webkit-dom/copilot-real.mjs`).

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function historyOf() {
  const loaded = {};
  loadUiModule(UI("sheet-refs.js"), loaded);
  loadUiModule(UI("sheet-delta.js"), loaded);
  loadUiModule(UI("command-history.js"), loaded);
  loadUiModule(UI("workspace-history.js"), loaded);
  return loaded.__CONSORSOFFICE_CREATE_WORKSPACE_HISTORY__({
    document: { getElementById: () => ({ textContent: "" }) },
    invokeIpc: async () => ({}),
    sheetDataStore: {},
    sheetStoreHelpers: {},
    ribbonIpcPayload: () => "{}",
    sheetHistory: {},
    getSheetController: () => ({}),
    getActiveSheetName: () => "S",
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    enqueueWorkspaceHistoryOp: (fn) => fn(),
  });
}

test("the records the controls leave inside a group are not kept, the epoch still moves, and the one record after it is the one step", () => {
  const history = historyOf();
  const epoch = history.getEpoch();
  history.beginGroup();
  history.pushRecord({ kind: "snapshot", sheets: {} });
  history.pushRecord({ kind: "snapshot", sheets: {} });
  history.endGroup();
  assert.equal(history.sizes().undo, 0, "nothing of the group is on the stack");
  assert.equal(history.getEpoch(), epoch + 2, "the history still counts the changes");
  history.pushRecord({ kind: "snapshot", sheets: {} });
  assert.equal(history.sizes().undo, 1, "after the group a record is kept again, one for the turn");
});

function turnOf({ realRuns = [], performed = [] } = {}) {
  const env = {};
  loadUiModule(UI("copilot-real-turn.js"), env);
  const calls = [];
  const slots = { active: null };
  const turn = env.__CONSORSOFFICE_COPILOT_REAL_TURN__.createRealTurn({
    real: {
      run: (mod, ops) => {
        calls.push(["real", ops.map((o) => o.id)]);
        const answer = realRuns.shift();
        return { done: Promise.resolve(answer(ops)), stop() {}, discard() {} };
      },
    },
    performer: {
      perform: (mod, ops) => {
        calls.push(["perform", ops.map((o) => o.id)]);
        return { done: Promise.resolve(performed.shift()?.(ops) ?? { operations: ops, completed: true }), stop() {}, discard() {} };
      },
    },
    applyOperations: async (mod, mode, ops, turnId, options) => {
      calls.push(["internal", ops.map((o) => o.id), options.noCommit === true]);
      return { applied: true, locations: [{ label: "내부 " + ops.map((o) => o.id).join("") }] };
    },
    restoreSnapshot: async (_snap, _res, options) => calls.push(["restore", options?.source]),
    beginGroup: () => calls.push(["begin"]),
    endGroup: () => calls.push(["end"]),
    commit: (snap, id) => calls.push(["commit", snap, id]),
    afterReal: (mod) => calls.push(["after", mod]),
    setActiveRun: (run) => {
      slots.active = run;
    },
    endRun: () => calls.push(["endRun"]),
  });
  return { turn, calls };
}

const ops = (...ids) => ids.map((id) => ({ id }));

test("a turn that the pointer does by hand commits one undo step after the group ends", async () => {
  const { turn, calls } = turnOf({ realRuns: [(list) => ({ completed: list.length, locations: [{ label: "손" }], rest: [], aborted: null })] });
  const res = await turn.apply("DOC", "edit", ops("a", "b"), "t1", [{ real: true, ops: ops("a", "b") }], "snap");
  assert.deepEqual(calls.map((c) => c[0]), ["begin", "real", "after", "end", "commit", "endRun"]);
  assert.deepEqual(calls.at(-2), ["commit", "snap", "t1"]);
  assert.equal(res.applied, true);
  assert.deepEqual(res.locations, [{ label: "손" }]);
});

test("a failed operation and everything after it go to the internal path in order, without a commit of their own", async () => {
  const { turn, calls } = turnOf({ realRuns: [(list) => ({ completed: 1, locations: [{ label: "손" }], rest: list.slice(1), aborted: null, failure: new Error("x") })] });
  const res = await turn.apply("SHEET", "edit", ops("a", "b", "c"), "t1", [{ real: true, ops: ops("a", "b") }, { real: false, ops: ops("c") }], "snap");
  assert.deepEqual(calls.filter((c) => c[0] === "internal"), [["internal", ["b", "c"], true]]);
  assert.equal(calls.filter((c) => c[0] === "commit").length, 1, "one step for the turn");
  assert.deepEqual(res.locations.map((l) => l.label), ["손", "내부 bc"]);
});

test("a stop ends the turn where it is, and a discard puts the turn's snapshot back", async () => {
  const stopped = turnOf({ realRuns: [() => ({ completed: 1, locations: [], rest: ops("b"), aborted: "stop" })] });
  const a = await stopped.turn.apply("DOC", "edit", ops("a", "b"), "t1", [{ real: true, ops: ops("a", "b") }], "snap");
  assert.equal(a.interrupted, true);
  assert.equal(stopped.calls.some((c) => c[0] === "internal"), false, "the rest is not applied");
  assert.equal(stopped.calls.some((c) => c[0] === "commit"), true, "what was done stays one step");
  const discarded = turnOf({ realRuns: [() => ({ completed: 1, locations: [], rest: ops("b"), aborted: "discard" })] });
  const b = await discarded.turn.apply("DOC", "edit", ops("a", "b"), "t1", [{ real: true, ops: ops("a", "b") }], "snap");
  assert.equal(b.discarded, true);
  assert.deepEqual(
    discarded.calls.filter((c) => c[0] === "restore" || c[0] === "commit"),
    [["restore", "internal-rollback"]],
    "discarding a turn restores silently as an internal rollback",
  );
});

test("the segments that the pointer cannot do are performed as before and applied without a commit", async () => {
  const { turn, calls } = turnOf({ realRuns: [(list) => ({ completed: list.length, locations: [], rest: [], aborted: null })] });
  await turn.apply("SHEET", "edit", ops("a", "b"), "t1", [{ real: true, ops: ops("a") }, { real: false, ops: ops("b") }], "snap");
  assert.deepEqual(calls.map((c) => c[0]), ["begin", "real", "perform", "internal", "after", "end", "commit", "endRun"]);
});

function loadZoomedHost({ probeWidth = 10, zoom = "150%" } = {}) {
  const stage = { style: { zoom } };
  const env = {
    innerWidth: 1100,
    innerHeight: 700,
    addEventListener() {},
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    document: {
      createElement: () => ({ style: {}, getBoundingClientRect: () => ({ width: probeWidth }), remove() {} }),
      body: { appendChild() {} },
      documentElement: { style: { setProperty() {} } },
      querySelector: (selector) => (selector === ".canvas-stage" ? stage : null),
    },
  };
  loadUiModule(UI("zoom-range.js"), env);
  loadUiModule(UI("copilot-actuator.js"), env);
  loadUiModule(UI("copilot-real.js"), env);
  return { env, stage };
}

test("actuator pointIn converts unscaled zoomed rects to screen px for hit-testing", () => {
  const { env, stage } = loadZoomedHost({ probeWidth: 10, zoom: "150%" });
  const cell = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 100, top: 40, width: 80, height: 20, right: 180, bottom: 60 }),
    closest: (selector) => (selector === ".canvas-stage" ? stage : null),
    contains: (node) => node === cell,
  };
  const probes = [];
  const doc = {
    defaultView: { innerWidth: 1100, innerHeight: 700 },
    addEventListener() {},
    removeEventListener() {},
    elementFromPoint(x, y) {
      probes.push([x, y]);
      // On screen at 150%, the cell sits at x:[150..270], y:[60..90].
      return x >= 150 && x <= 270 && y >= 60 && y <= 90 ? cell : { tagName: "BUTTON", getBoundingClientRect: () => ({ left: 0, top: 0, right: 1100, bottom: 100 }) };
    },
  };
  const actuator = env.__CONSORSOFFICE_COPILOT_ACTUATOR__.createActuator({ document: doc, win: env });
  const spot = actuator.pointIn(cell);
  actuator.dispose();
  assert.ok(spot, "pointIn must hit the zoomed cell in screen coordinates");
  assert.equal(spot.hit, cell);
  assert.deepEqual({ x: spot.x, y: spot.y }, { x: 210, y: 75 });
  assert.deepEqual(probes[0], [210, 75]);
});

test("real runner uses screen rects for zoomed range selection, caret, and input caret, and rolls back with internal-rollback on failure/hands/stop", async () => {
  const { env, stage } = loadZoomedHost({ probeWidth: 10, zoom: "150%" });
  const textNode = { nodeType: 3, data: "가나다라마", parentElement: null };
  const para = {
    isConnected: true,
    tagName: "P",
    textContent: "가나다라마",
    getBoundingClientRect: () => ({ left: 100, top: 200, width: 200, height: 20, right: 300, bottom: 220 }),
    closest: (selector) => (selector === ".canvas-stage" ? stage : null),
    contains: (node) => node === para || node === textNode,
    focus() { doc.activeElement = para; },
    ownerDocument: null,
  };
  textNode.parentElement = para;
  const rangeRect = { left: 100, top: 200, width: 60, height: 20, right: 160, bottom: 220 };
  const makeRange = () => ({
    startContainer: textNode,
    startOffset: 0,
    endContainer: textNode,
    endOffset: 5,
    setStart(n, o) { this.startContainer = n; this.startOffset = o; },
    setEnd(n, o) { this.endContainer = n; this.endOffset = o; },
    cloneRange() { return makeRange(); },
    collapse() {},
    getClientRects: () => [rangeRect],
    getBoundingClientRect: () => rangeRect,
  });
  const listeners = new Map();
  const doc = {
    defaultView: null,
    activeElement: null,
    body: {},
    createTreeWalker: () => {
      let done = false;
      return { nextNode: () => (done ? null : ((done = true), textNode)) };
    },
    createRange: makeRange,
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((f) => f !== fn));
    },
    elementFromPoint(x, y) {
      // Screen coordinates of para: x:[150..450], y:[300..330].
      return x >= 150 && x <= 450 && y >= 300 && y <= 330 ? para : null;
    },
    caretRangeFromPoint: () => makeRange(),
    execCommand: () => true,
  };
  para.ownerDocument = doc;
  const selection = {
    rangeCount: 1,
    getRangeAt: () => makeRange(),
    collapse() {},
    setBaseAndExtent() {},
    removeAllRanges() {},
    addRange() {},
  };
  const win = {
    ...env,
    innerWidth: 1100,
    innerHeight: 700,
    getSelection: () => selection,
    getComputedStyle: () => ({ paddingLeft: "4px", paddingRight: "4px", paddingTop: "2px", fontSize: "14px", lineHeight: "20px", fontFamily: "sans-serif" }),
    MouseEvent: class { constructor(t, init) { this.type = t; Object.assign(this, init); } },
    KeyboardEvent: class { constructor(t, init) { this.type = t; Object.assign(this, init); } },
    InputEvent: class { constructor(t, init) { this.type = t; Object.assign(this, init); } },
  };
  doc.defaultView = win;
  para.dispatchEvent = () => true;

  const moved = [];
  const carets = [];
  const selections = [];
  const restores = [];
  const makeCursor = () => ({
    show() {}, hide() {}, destroy() {}, press() {}, interrupt() {}, setIdle() {},
    place() {},
    moveTo: async (x, y) => { moved.push([x, y]); },
    animate: async (_ms, fn) => { fn(1); },
    setCaret: (r) => { if (r) carets.push(r); },
    setSelection: (rs) => { if (rs.length) selections.push(rs); },
  });
  const makeTypist = () => ({
    type: async (text, onPrefix) => { onPrefix(text); return { typed: text.length }; },
    stop() {},
  });
  const runner = env.__CONSORSOFFICE_COPILOT_REAL__.createRealRunner({
    document: doc,
    win,
    createCursor: makeCursor,
    createTypist: makeTypist,
    captureSnapshot: () => ({ snap: 1 }),
    restoreSnapshot: async (_snap, _res, options) => { restores.push(options); },
    planners: {
      DOC: {
        supports: () => 1,
        plan: (op) => op.mode === "ok"
          ? { steps: [{ act: "select", find: () => para, from: 0, to: 5 }, { act: "type", find: () => para, text: "새" }], locations: [] }
          : op.mode === "fail"
            ? { steps: [{ act: "click", find: () => null }], locations: [] }
            : { steps: [{ act: "wait", ms: 20 }], locations: [] },
      },
    },
  });

  // 1. Zoomed selectText + showCaret use screen coordinates (1.5x).
  const okRes = await runner.run("DOC", [{ mode: "ok" }]).done;
  assert.equal(okRes.completed, 1);
  assert.equal(okRes.failure, null);
  assert.deepEqual(moved[0], [151, 315], "selectText starts at scaled range left+1, center-y");
  assert.ok(carets.some((c) => c.left === 240 && c.top === 300 && c.height === 30), "showCaret scales collapsed range rect to screen px");
  assert.ok(selections.some((rs) => rs[0].left === 150 && rs[0].width === 90), "liveSelectionRects scales selection boxes to screen px");

  // 2. Failure rolls back with source: "internal-rollback".
  restores.length = 0;
  const failRes = await runner.run("DOC", [{ mode: "fail" }]).done;
  assert.equal(failRes.completed, 0);
  assert.equal(restores.length, 1);
  assert.equal(restores[0]?.source, "internal-rollback");

  // 3. Trusted hands event and stop() both roll back with source: "internal-rollback".
  const asyncWin = { ...win, setTimeout: (fn, ms) => setTimeout(fn, ms) };
  const asyncRunner = env.__CONSORSOFFICE_COPILOT_REAL__.createRealRunner({
    document: doc,
    win: asyncWin,
    createCursor: makeCursor,
    createTypist: makeTypist,
    captureSnapshot: () => ({ snap: 2 }),
    restoreSnapshot: async (_snap, _res, options) => { restores.push(options); },
    planners: { DOC: { supports: () => 1, plan: () => ({ steps: [{ act: "wait", ms: 500 }], locations: [] }) } },
  });
  restores.length = 0;
  const handRun = asyncRunner.run("DOC", [{ mode: "wait" }]);
  for (const fn of listeners.get("pointerdown") || []) fn({ type: "pointerdown", isTrusted: true, target: para });
  const handRes = await handRun.done;
  assert.equal(handRes.aborted, "hands");
  assert.equal(restores.at(-1)?.source, "internal-rollback");

  restores.length = 0;
  const stopRun = asyncRunner.run("DOC", [{ mode: "wait" }]);
  stopRun.stop();
  const stopRes = await stopRun.done;
  assert.equal(stopRes.aborted, "stop");
  assert.equal(restores.at(-1)?.source, "internal-rollback");
});

test("performer converts unscaled zoomed element and range rects to screen coordinates", async () => {
  const { env, stage } = loadZoomedHost({ probeWidth: 10, zoom: "150%" });
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-perform-slide.js"), env);
  loadUiModule(UI("copilot-perform-sheet.js"), env);
  loadUiModule(UI("copilot-perform-ext.js"), env);
  loadUiModule(UI("copilot-perform-hwp.js"), env);
  loadUiModule(UI("copilot-perform-cite.js"), env);
  loadUiModule(UI("copilot-perform.js"), env);
  const cell = {
    textContent: "",
    childNodes: [],
    replaceChildren() {},
    getBoundingClientRect: () => ({ left: 100, top: 40, width: 80, height: 20, right: 180, bottom: 60 }),
    closest: (selector) => (selector === ".canvas-stage" ? stage : null),
  };
  const moved = [];
  const selections = [];
  const perf = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: {
      querySelector: (sel) => (sel === '#sheet-grid td[data-cell="A1"]' ? cell : null),
      getElementById: () => null,
      addEventListener() {},
      removeEventListener() {},
    },
    win: env,
    docBlocksOf: () => [],
    getWorkspacePanels: () => ({}),
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => ({}),
    isReducedMotion: () => false,
    blockText: (x) => String(x?.text ?? x),
    createCursor: () => ({
      timing: { now: () => 0, requestAnimationFrame: (fn) => { fn(); return 1; }, cancelAnimationFrame() {} },
      show() {}, hide() {}, destroy() {}, press() {}, interrupt() {}, setIdle() {},
      place() {},
      moveTo: async (x, y) => { moved.push([x, y]); return true; },
      setCaret() {},
      setSelection: (rs) => { if (rs.length) selections.push(rs); },
    }),
    createTypist: () => ({ type: async (t, cb) => { cb(t); return { typed: t.length, completed: true }; }, stop() {} }),
  });
  const res = await perf.perform("SHEET", [{ op: "sheet.write", cells: [{ coord: "A1", raw: "값" }] }]).done;
  assert.equal(res.completed, true);
  assert.deepEqual(moved[0], [158, 70], "performer glides to scaled cell left+8 and vertical center");
  assert.deepEqual(selections[0][0], { left: 150, top: 60, width: 120, height: 30, right: 270, bottom: 90 });
});
