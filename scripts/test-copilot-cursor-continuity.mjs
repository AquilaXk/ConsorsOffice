import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPerformParts, loadUiModule } from "./test-support/load-ui-module.mjs";

// P2: one copilot turn keeps one cursor instance and continues from its last position when real control segments and
// performance segments alternate, then cleans the cursor up once when the turn ends, stops, is discarded or fails.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function loadEnv() {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);
  return env;
}

function instantTiming() {
  let t = 0;
  return {
    now: () => (t += 1000),
    requestAnimationFrame: (fn) => setImmediate(() => fn(t)),
    cancelAnimationFrame: (id) => clearImmediate(id),
  };
}

const rectEl = (left, top, width, height) => ({
  isConnected: true,
  value: "",
  getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
  scrollIntoView() {},
  dispatchEvent: () => true,
});

function stubCursor() {
  let pos = { x: 0, y: 0 };
  const events = [];
  return {
    events,
    timing: instantTiming(),
    show() { events.push(["show"]); },
    setStatus(s) { events.push(["status", s]); },
    hide() { events.push(["hide"]); },
    destroy() { events.push(["destroy"]); },
    exit() { events.push(["exit"]); return Promise.resolve(true); },
    place(x, y) { pos = { x, y }; events.push(["place", { x, y }]); },
    moveTo(x, y) {
      events.push(["move", { ...pos }, { x, y }]);
      pos = { x, y };
      return Promise.resolve(true);
    },
    animate(_ms, step) { step(1); return Promise.resolve(true); },
    press(down) { events.push(["press", down]); },
    setSelection(rects) { events.push(["select", rects.length]); },
    setCaret(rect) { events.push(["caret", rect ? 1 : 0]); },
    setIdle() {},
    interrupt() { events.push(["interrupt"]); },
  };
}

function buildFixture(env, { planner, queuedTimers = false } = {}) {
  const pdfCard = rectEl(400, 200, 200, 100);
  const handlers = new Map();
  const timers = [];
  const presence = [];
  const cursors = [];
  let turnCreations = 0;
  let realCreations = 0;
  let performerCreations = 0;
  let activeRun = null;

  const win = {
    innerWidth: 1100,
    innerHeight: 700,
    getSelection: () => undefined,
    setTimeout: queuedTimers
      ? (fn) => { timers.push(fn); return timers.length; }
      : (fn) => { fn(); return 1; },
    clearTimeout() {},
    matchMedia: () => ({ matches: false }),
  };
  const document = {
    defaultView: win,
    activeElement: null,
    body: {},
    addEventListener(type, fn) {
      const list = handlers.get(type) || [];
      list.push(fn);
      handlers.set(type, list);
    },
    removeEventListener(type, fn) {
      handlers.set(type, (handlers.get(type) || []).filter((f) => f !== fn));
    },
    getElementById: (id) => (id === "pdf-page-card" ? pdfCard : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    elementFromPoint: () => null,
    execCommand: () => true,
  };

  const makeTypist = () => ({
    type: async (text, onPrefix) => { onPrefix?.(text); return { typed: text.length }; },
    stop() {},
  });
  const onPresenceCursor = (cursor) => presence.push(cursor ? "attach" : "detach");

  const real = env.__CONSORSOFFICE_COPILOT_REAL__.createRealRunner({
    document,
    win,
    createCursor: () => {
      realCreations += 1;
      const cursor = stubCursor();
      cursors.push(cursor);
      return cursor;
    },
    createTypist: makeTypist,
    onPresenceCursor,
    captureSnapshot: () => ({ snap: 1 }),
    restoreSnapshot: async () => {},
    planners: {
      PDF: {
        supports: () => 1,
        plan: (op) => planner(op),
      },
    },
  });

  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document,
    win,
    docBlocksOf: () => [],
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => {
      performerCreations += 1;
      const cursor = stubCursor();
      cursors.push(cursor);
      return cursor;
    },
    createTypist: makeTypist,
    onPresenceCursor,
  });

  const logs = [];
  const turn = env.__CONSORSOFFICE_COPILOT_REAL_TURN__.createRealTurn({
    real,
    performer,
    applyOperations: async () => ({ applied: true, locations: [] }),
    restoreSnapshot: async () => {},
    beginGroup: () => logs.push("begin"),
    endGroup: () => logs.push("end"),
    commit: () => logs.push("commit"),
    afterReal: () => logs.push("after"),
    setActiveRun: (run) => { activeRun = run; },
    endRun: () => { activeRun = null; logs.push("endRun"); },
    createCursor: () => {
      turnCreations += 1;
      const cursor = stubCursor();
      cursors.push(cursor);
      return cursor;
    },
    onPresenceCursor: (cursor) => presence.push(cursor ? "attach" : "detach"),
    win,
  });

  return {
    turn,
    win,
    docs: document,
    cursors,
    presence,
    logs,
    timers,
    counts: () => ({ turnCreations, realCreations, performerCreations }),
    activeRun: () => activeRun,
  };
}

const cursorOf = (events, name) => events.filter((e) => e[0] === name);
const realOp = (left, top) => ({ op: "test.real", el: rectEl(left, top, 20, 20), value: 1 });
const pdfOp = () => ({ op: "pdf.point", page: 1 });
const setValuePlanner = (op) => {
  if (op.op === "test.boom") throw new Error("planned failure");
  return { steps: [{ act: "setValue", find: () => op.el, value: op.value }], locations: [{ label: "real" }] };
};

test("one turn shares one cursor across alternating real and performed segments and continues from the last position", async () => {
  const env = loadEnv();
  const fixture = buildFixture(env, { planner: setValuePlanner });
  const first = realOp(100, 300);
  const second = realOp(50, 100);
  const segments = [
    { real: true, ops: [first] },
    { real: false, ops: [pdfOp()] },
    { real: true, ops: [second] },
  ];
  const res = await fixture.turn.apply("PDF", "edit", [first, pdfOp(), second], "t1", segments, null);

  assert.equal(res.applied, true);
  assert.deepEqual(fixture.counts(), { turnCreations: 1, realCreations: 0, performerCreations: 0 }, "the turn creates the cursor once and both runners reuse it");
  assert.equal(fixture.cursors.length, 1);
  const cursor = fixture.cursors[0];
  const places = cursorOf(cursor.events, "place");
  assert.deepEqual(places, [["place", { x: 640, y: 200 }]], "only the first segment starts at the shell corner");
  const moves = cursorOf(cursor.events, "move");
  assert.deepEqual(moves, [
    ["move", { x: 640, y: 200 }, { x: 110, y: 310 }],
    ["move", { x: 110, y: 310 }, { x: 500, y: 250 }],
    ["move", { x: 500, y: 250 }, { x: 60, y: 110 }],
  ], "each segment continues from where the previous segment left the cursor");
  assert.deepEqual(fixture.presence, ["attach", "detach"], "presence attaches once for the turn and detaches once at the end");
  assert.equal(cursorOf(cursor.events, "exit").length, 1, "exit runs once at the end of the turn");
  assert.equal(cursorOf(cursor.events, "hide").length, 1);
  assert.equal(cursorOf(cursor.events, "destroy").length, 1, "the turn destroys the cursor when it ends");
  const order = cursor.events.filter((e) => ["exit", "hide", "destroy"].includes(e[0])).map((e) => e[0]);
  assert.deepEqual(order, ["exit", "hide", "destroy"], "exit, hide, then destroy");
  assert.equal(fixture.activeRun(), null);

  // The next turn starts a fresh cursor at the corner.
  const nextOp = realOp(200, 200);
  await fixture.turn.apply("PDF", "edit", [nextOp], "t2", [{ real: true, ops: [nextOp] }], null);
  assert.deepEqual(fixture.counts(), { turnCreations: 2, realCreations: 0, performerCreations: 0 }, "a new turn may use a new cursor");
  const next = fixture.cursors[1];
  assert.deepEqual(cursorOf(next.events, "place"), [["place", { x: 640, y: 200 }]], "the new turn starts from the shell corner again");
  assert.equal(cursorOf(next.events, "destroy").length, 1);
});

async function waitForTimers(fixture) {
  for (let i = 0; i < 20 && fixture.timers.length === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(fixture.timers.length > 0, "the real segment is waiting between steps");
}

function flushTimers(fixture) {
  while (fixture.timers.length > 0) fixture.timers.shift()();
}

test("a stopped turn interrupts and destroys the shared cursor without an exit animation", async () => {
  const env = loadEnv();
  const fixture = buildFixture(env, { planner: setValuePlanner, queuedTimers: true });
  const op = realOp(100, 300);
  const pending = fixture.turn.apply("PDF", "edit", [op], "t1", [{ real: true, ops: [op] }, { real: false, ops: [pdfOp()] }], null);
  await waitForTimers(fixture);
  fixture.activeRun().stop();
  flushTimers(fixture);
  const res = await pending;
  assert.equal(res.interrupted, true);
  assert.equal(fixture.cursors.length, 1);
  const cursor = fixture.cursors[0];
  assert.equal(cursorOf(cursor.events, "exit").length, 0, "stopping skips the exit animation");
  assert.equal(cursorOf(cursor.events, "destroy").length, 1, "the cursor is destroyed after a stop");
  assert.equal(cursorOf(cursor.events, "hide").length, 1);
  assert.deepEqual(fixture.presence, ["attach", "detach"]);
  assert.equal(fixture.activeRun(), null);
});

test("a discarded turn destroys the shared cursor and rolls back", async () => {
  const env = loadEnv();
  const fixture = buildFixture(env, { planner: setValuePlanner, queuedTimers: true });
  const op = realOp(100, 300);
  const pending = fixture.turn.apply("PDF", "edit", [op], "t1", [{ real: true, ops: [op] }], null);
  await waitForTimers(fixture);
  fixture.activeRun().discard();
  flushTimers(fixture);
  const res = await pending;
  assert.equal(res.discarded, true);
  const cursor = fixture.cursors[0];
  assert.equal(cursorOf(cursor.events, "destroy").length, 1, "the cursor is destroyed after a discard");
  assert.deepEqual(fixture.presence, ["attach", "detach"]);
  assert.equal(fixture.activeRun(), null);
});

test("an error during the turn still destroys the shared cursor", async () => {
  const env = loadEnv();
  const boom = { op: "test.boom" };
  const fixture = buildFixture(env, { planner: setValuePlanner });
  await assert.rejects(
    fixture.turn.apply("PDF", "edit", [boom], "t1", [{ real: true, ops: [boom] }], null),
    /planned failure/,
  );
  assert.equal(fixture.cursors.length, 1);
  const cursor = fixture.cursors[0];
  assert.equal(cursorOf(cursor.events, "exit").length, 0, "an error skips the exit animation");
  assert.equal(cursorOf(cursor.events, "hide").length, 1);
  assert.equal(cursorOf(cursor.events, "destroy").length, 1, "the cursor is destroyed after an error");
  assert.deepEqual(fixture.presence, ["attach", "detach"]);
  assert.equal(fixture.activeRun(), null);
});
