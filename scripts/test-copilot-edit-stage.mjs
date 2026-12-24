import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPerformParts, loadUiModule } from "./test-support/load-ui-module.mjs";

// PD-764: the 3-stage edit contract of the existing PD-534 presentation. A completed animation writes the same
// operations as reduced motion and restores the temporary DOM; a stop or an error cleans up the overlay,
// the listeners and the temporary text at once.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function makeTextEl(initialText, tagName = "P") {
  let text = String(initialText ?? "");
  const classes = new Set();
  const textNode = {
    nodeType: 3,
    get data() { return text; },
    set data(v) { text = String(v); },
    cloneNode() { return { nodeType: 3, data: text }; },
  };
  return {
    tagName,
    isConnected: true,
    dataset: {},
    focused: 0,
    focus() { this.focused += 1; },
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
}

function instantTiming() {
  let t = 0;
  return { now: () => (t += 1000), requestAnimationFrame: (fn) => setImmediate(() => fn(t)), cancelAnimationFrame: (id) => clearImmediate(id) };
}

function buildEnv(blocks, { reduced = false, createCursor = null } = {}) {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const handlers = new Map();
  const doc = {
    activeElement: null,
    addEventListener(type, fn) {
      const list = handlers.get(type) || [];
      list.push(fn);
      handlers.set(type, list);
    },
    removeEventListener(type, fn) {
      handlers.set(type, (handlers.get(type) || []).filter((f) => f !== fn));
    },
    getElementById: (id) => (id === "doc-editor" ? { insertBefore() {} } : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeTextEl("", tag.toUpperCase()),
  };
  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: doc,
    win: { getSelection: () => null },
    docBlocksOf: () => blocks,
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => reduced,
    createCursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => { setImmediate(fn); return 1; },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
  });
  return { env, performer, doc, handlers };
}

function stubCursor(events, { placeThrowsAt = 0, hangMove = false } = {}) {
  let pos = { x: 0, y: 0 };
  let placeCount = 0;
  let releaseMove = null;
  return {
    events,
    timing: instantTiming(),
    show() { events.push(["show"]); },
    setStatus(s) { events.push(["status", s]); },
    hide() { events.push(["hide"]); },
    destroy() { events.push(["destroy"]); },
    exit() { events.push(["exit"]); return Promise.resolve(true); },
    place(x, y) {
      placeCount += 1;
      if (placeThrowsAt && placeCount === placeThrowsAt) throw new Error("boom");
      pos = { x, y };
      events.push(["place", Math.round(x), Math.round(y)]);
    },
    moveTo(x, y) {
      if (hangMove) return new Promise((resolve) => { releaseMove = resolve; });
      pos = { x, y };
      return Promise.resolve(true);
    },
    animate(_ms, step) { step(1); return Promise.resolve(true); },
    press(down) { events.push(["press", down]); },
    setSelection(rects) { events.push(["select", rects.length]); },
    setCaret(rect) { events.push(["caret", rect ? 1 : 0]); },
    setIdle() {},
    interrupt() { releaseMove?.(false); releaseMove = null; },
  };
}

test("a completed 3-stage edit returns the same operations as reduced motion and restores the temporary DOM", async () => {
  const ops = [{
    op: "doc.replace_paragraphs",
    replacements: [{ index: 0, text: "새 문장" }, { index: 1, text: "둘째 교체" }],
  }];
  const reducedBlocks = [makeTextEl("기존 문장"), makeTextEl("둘째 문단")];
  const reduced = buildEnv(reducedBlocks, { reduced: true });
  const fast = reduced.performer.perform("DOC", ops);
  assert.equal(fast.active, false, "reduced motion skips the presentation");
  const reducedResult = await fast.done;
  assert.deepEqual(reducedResult.operations, ops);

  const blocks = [makeTextEl("기존 문장"), makeTextEl("둘째 문단")];
  const events = [];
  const animated = buildEnv(blocks, { createCursor: () => stubCursor(events) });
  const run = animated.performer.perform("DOC", ops);
  assert.equal(run.active, true);
  const result = await run.done;
  assert.deepEqual(result.operations, reducedResult.operations, "the final operations are the same with and without animation");
  assert.equal(result.completed, true);
  assert.deepEqual(blocks.map((el) => el.textContent), ["기존 문장", "둘째 문단"], "temporary typed text is reverted before the final apply");
  assert.deepEqual(events.filter((e) => e[0] === "destroy").length, 1);
  assert.equal(animated.handlers.size === 0 || Array.from(animated.handlers.values()).every((list) => list.length === 0), true);
});

test("a stop during the selection stage drops the unstarted edit and clears the cursor and listeners", async () => {
  const blocks = [makeTextEl("기존 문장")];
  const events = [];
  const cursor = stubCursor(events, { hangMove: true });
  const { performer, handlers } = buildEnv(blocks, { createCursor: () => cursor });
  const ops = [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "새 문장" }] }];
  const run = performer.perform("DOC", ops);
  await new Promise((resolve) => setImmediate(resolve));
  run.stop();
  const result = await run.done;
  assert.equal(result.interrupted, true);
  assert.deepEqual(result.operations, [], "nothing of the unstarted edit is written");
  assert.equal(blocks[0].textContent, "기존 문장", "the temporary DOM is restored");
  assert.deepEqual(events.filter((e) => e[0] === "destroy").length, 1);
  assert.equal(Array.from(handlers.values()).every((list) => list.length === 0), true, "hand listeners are removed");
});

test("an error while typing cleans up the overlay, temporary text and listeners at once", async () => {
  const blocks = [makeTextEl("기존 문장")];
  const events = [];
  const cursor = stubCursor(events, { placeThrowsAt: 4 });
  const { performer, handlers } = buildEnv(blocks, { createCursor: () => cursor });
  const ops = [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "새 가나다" }] }];
  const run = performer.perform("DOC", ops);
  await assert.rejects(run.done, /boom/);
  assert.equal(blocks[0].textContent, "기존 문장", "an error does not leave the temporary text behind");
  assert.deepEqual(events.filter((e) => e[0] === "destroy").length, 1);
  assert.deepEqual(events.filter((e) => e[0] === "hide").length, 1);
  assert.equal(Array.from(handlers.values()).every((list) => list.length === 0), true, "hand listeners are removed on error");
});
