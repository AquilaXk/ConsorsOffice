import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

const UI = (name) => path.join(path.dirname(fileURLToPath(import.meta.url)), "../crates/consorsoffice-app/ui", name);

// ---- 1. doc-batch.js ref-counted coordinator --------------------------------------------------

test("doc-batch: ref-counted nesting, try/finally throw safety, and async batch support", async () => {
  const env = {};
  loadUiModule(UI("doc-batch.js"), env);
  const batch = env.__CONSORSOFFICE_DOC_BATCH__;
  assert.ok(batch, "doc-batch exports __CONSORSOFFICE_DOC_BATCH__");

  const editor = { id: "doc-editor" };
  let flushes = 0;
  const off = batch.onBatchEnd(editor, () => { flushes += 1; });

  assert.equal(batch.isBatchActive(editor), false);
  const out = batch.withDocBatch(editor, () => {
    assert.equal(batch.isBatchActive(editor), true);
    batch.withDocBatch(editor, () => {
      assert.equal(batch.isBatchActive(editor), true);
    });
    assert.equal(batch.isBatchActive(editor), true, "still active until outermost exits");
    assert.equal(flushes, 0, "no intermediate flush on inner exit");
    return 42;
  });
  assert.equal(out, 42);
  assert.equal(batch.isBatchActive(editor), false);
  assert.equal(flushes, 1, "flushes exactly once on outermost exit");

  // Sync throw must still decrement depth and flush without leaking active state.
  assert.throws(() => {
    batch.withDocBatch(editor, () => {
      throw new Error("boom");
    });
  }, /boom/);
  assert.equal(batch.isBatchActive(editor), false, "depth restored after throw");
  assert.equal(flushes, 2, "flush ran in finally after throw");

  // Async batch stays active across awaits and flushes once on settle (resolve & reject).
  await batch.withDocBatch(editor, async () => {
    assert.equal(batch.isBatchActive(editor), true);
    await Promise.resolve();
    assert.equal(batch.isBatchActive(editor), true);
  });
  assert.equal(batch.isBatchActive(editor), false);
  assert.equal(flushes, 3);

  await assert.rejects(
    batch.withDocBatch(editor, async () => {
      await Promise.resolve();
      throw new Error("async-boom");
    }),
    /async-boom/
  );
  assert.equal(batch.isBatchActive(editor), false);
  assert.equal(flushes, 4);

  off();
  batch.withDocBatch(editor, () => {});
  assert.equal(flushes, 4, "unsubscribed listener is not called");
});

// ---- 2. Fake layout helper for doc-pages incremental pagination + batch coalescing -----------

const NATURAL_GAP = 10;

function fakeDocPage(heights, { tags = [], keepIndices = [], breakIndices = [], verticalAlign = "top" } = {}) {
  const raf = [];
  let reads = 0;
  const observers = [];
  const attrs = new Map();
  const make = (tag, h) => {
    const style = new Map();
    const el = {
      nodeType: 1,
      tagName: tag,
      h,
      hidden: false,
      className: "",
      dataset: {},
      style: {
        setProperty: (k, v) => style.set(k, v),
        removeProperty: (k) => style.delete(k),
        get: (k) => style.get(k),
        has: (k) => style.has(k),
      },
      classList: { contains: (c) => el.className.split(" ").includes(c) },
      getAttribute: (k) => (k === "style" ? [...style].map(([a, b]) => a + ":" + b).join(";") : attrs.get(el)?.[k] ?? null),
      setAttribute(k, v) { attrs.set(el, { ...attrs.get(el), [k]: v }); },
      removeAttribute(k) { const a = { ...attrs.get(el) }; delete a[k]; attrs.set(el, a); },
      get parentElement() { return editor; },
      children: [],
      contains: (n) => n === el || el.children.includes(n),
      getBoundingClientRect: () => { reads += 1; return rectOf(el); },
    };
    return el;
  };
  const rectOf = (el) => {
    let bottom = 38;
    for (const child of editor.children) {
      if (child.tagName === "FOOTER" || child.hidden) continue;
      const pushed = child.getAttribute("data-eo-pg")?.includes("m") && child.style.has("--pg-mt");
      const top = bottom + (pushed ? Number.parseFloat(child.style.get("--pg-mt")) : NATURAL_GAP);
      bottom = top + child.h;
      if (child === el) return { top, bottom, height: child.h, width: 794 };
    }
    return { top: 0, bottom: 0, height: 0, width: 794 };
  };
  const editorStyle = new Map();
  const editor = {
    nodeType: 1,
    tagName: "ARTICLE",
    isConnected: true,
    offsetWidth: 794,
    dataset: verticalAlign !== "top" ? { eoVerticalAlign: verticalAlign } : {},
    children: [],
    className: "",
    style: { setProperty: (k, v) => editorStyle.set(k, v), removeProperty: (k) => editorStyle.delete(k), maxWidth: "" },
    classList: {
      contains: (c) => editor.className.split(" ").includes(c),
      toggle(c, on) {
        const set = new Set(editor.className.split(" ").filter(Boolean));
        if (on) set.add(c); else set.delete(c);
        editor.className = [...set].join(" ");
      },
    },
    getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0, width: 794 }),
    getClientRects: () => [{}],
    addEventListener() {},
    removeEventListener() {},
    contains: (n) => editor.children.includes(n) || n === editor,
    querySelector: () => editor.children.find((c) => c.tagName === "FOOTER") ?? null,
    appendChild(c) { editor.children.push(c); c.children = c.children ?? []; return c; },
  };
  heights.forEach((h, i) => {
    const el = make(tags[i] || "P", h);
    if (keepIndices.includes(i)) el.dataset.eoKeepNext = "1";
    if (breakIndices.includes(i)) el.dataset.eoBreak = "page";
    editor.children.push(el);
  });
  const documentStub = {
    createElement: (tag) =>
      Object.assign(make(tag.toUpperCase(), 0), {
        children: [],
        lastChild: null,
        setAttribute() {},
        remove() {},
        appendChild(c) { this.children.push(c); this.lastChild = c; },
      }),
    addEventListener() {},
    removeEventListener() {},
  };
  let padTop = 48;
  const env = {
    requestAnimationFrame: (fn) => raf.push(fn),
    getComputedStyle: () => ({
      fontSize: "16px",
      lineHeight: "26.4px",
      display: "block",
      paddingTop: padTop + "px",
      paddingBottom: "48px",
      paddingLeft: "56px",
      paddingRight: "56px",
    }),
    MutationObserver: class {
      constructor(cb) { this.cb = cb; this.pending = []; observers.push(this); }
      observe() {}
      disconnect() {}
      takeRecords() { return this.pending.splice(0); }
    },
    CSS: { supports: () => false },
    getSelection: () => null,
  };
  loadUiModule(UI("doc-batch.js"), env);
  loadUiModule(UI("doc-pages-core.js"), env);
  loadUiModule(UI("doc-pages.js"), env);
  const pages = env.__CONSORSOFFICE_CREATE_DOC_PAGES__({ document: documentStub, env });
  pages.attach(editor);
  return {
    editor,
    env,
    pages,
    batch: env.__CONSORSOFFICE_DOC_BATCH__,
    observers,
    make,
    raf,
    setPadTop: (px) => { padTop = px; },
    flush: () => raf.splice(0).forEach((fn) => fn()),
    reads: () => reads,
    resetReads: () => { reads = 0; },
    touch: (el) => { observers[0].cb([{ type: "characterData", target: el }]); },
    mutateAttr: (target, attributeName) => { observers[0].cb([{ type: "attributes", target, attributeName }]); },
  };
}

test("doc-pages: incremental prefix-preserving pagination scans fewer units on tail edits and matches full plan exactly", () => {
  const heights = Array.from({ length: 120 }, (_, i) => (i % 7 === 0 ? 180 : 120));
  const tags = Array.from({ length: 120 }, (_, i) => (i % 15 === 0 ? "H2" : "P"));
  const p = fakeDocPage(heights, { tags });
  p.pages.layoutNow();
  const initialStats = p.pages.lastPlanStats();
  assert.equal(initialStats.totalUnits, 120);
  assert.equal(initialStats.plannedUnits, 120);
  assert.equal(initialStats.incremental, false);

  // Edit near the tail (block 105): should preserve prefix pages and plan far fewer units.
  p.editor.children[105].h = 340;
  p.touch(p.editor.children[105]);
  p.flush();

  const incStats = p.pages.lastPlanStats();
  assert.equal(incStats.incremental, true, `expected incremental plan, got ${JSON.stringify(incStats)}`);
  assert.ok(incStats.startIndex >= 90, `expected startIndex >= 90, got ${incStats.startIndex}`);
  assert.ok(incStats.plannedUnits <= 30, `expected <= 30 planned units instead of 120, got ${incStats.plannedUnits}`);

  const incBlockPages = p.pages.blockPages().map((b) => [b.page, b.endPage]);
  const incPrint = p.pages.printPlan().units.map((u) => [u.top, u.height, u.page, u.endPage]);
  const incCount = p.pages.pageCount();

  // Compare against a fresh full pagination of the exact same heights!
  const nextHeights = [...heights];
  nextHeights[105] = 340;
  const fresh = fakeDocPage(nextHeights, { tags });
  fresh.pages.layoutNow();
  assert.equal(incCount, fresh.pages.pageCount());
  assert.deepEqual(incBlockPages, fresh.pages.blockPages().map((b) => [b.page, b.endPage]));
  assert.deepEqual(incPrint, fresh.pages.printPlan().units.map((u) => [u.top, u.height, u.page, u.endPage]));

  // Margin/geometry change falls back cleanly to full plan (startIndex = 0).
  p.setPadTop(96);
  p.mutateAttr(p.editor, "data-eo-page");
  p.flush();
  const geoStats = p.pages.lastPlanStats();
  assert.equal(geoStats.incremental, false, "margin/page-setup change falls back to full plan");
  assert.equal(geoStats.startIndex, 0);
  assert.equal(geoStats.plannedUnits, 120);
});

test("doc-pages: randomized tail edits with headings, keep-next, and forced breaks match fresh full pagination identically", () => {
  let seed = 424242;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (let round = 0; round < 25; round += 1) {
    const count = 60;
    const heights = Array.from({ length: count }, () => 60 + rand(220));
    const tags = Array.from({ length: count }, (_, i) => (i % 9 === 0 ? "H2" : "P"));
    const breakIndices = [15, 35];
    const p = fakeDocPage(heights, { tags, breakIndices });
    p.pages.layoutNow();

    const editIdx = 36 + rand(count - 36);
    const newH = 50 + rand(400);
    p.editor.children[editIdx].h = newH;
    p.touch(p.editor.children[editIdx]);
    p.flush();

    const stats = p.pages.lastPlanStats();
    assert.equal(stats.incremental, true, `round ${round} edit at ${editIdx} should be incremental`);
    assert.ok(stats.plannedUnits < count, `round ${round} planned ${stats.plannedUnits} < ${count}`);

    const freshHeights = [...heights];
    freshHeights[editIdx] = newH;
    const fresh = fakeDocPage(freshHeights, { tags, breakIndices });
    fresh.pages.layoutNow();
    assert.equal(p.pages.pageCount(), fresh.pages.pageCount(), `round ${round} pageCount`);
    assert.deepEqual(
      p.pages.printPlan().units.map((u) => [u.top, u.height, u.page, u.endPage]),
      fresh.pages.printPlan().units.map((u) => [u.top, u.height, u.page, u.endPage]),
      `round ${round} exact unit geometry match`
    );
  }
});

// ---- 3. Single-frame MutationObserver batch coalescing across all 7 doc observers -------------

test("doc-batch coalescing: doc-pages defers 50 mutations in a batch and schedules 1 rAF on exit", () => {
  const p = fakeDocPage(Array.from({ length: 60 }, () => 120));
  p.pages.layoutNow();
  p.raf.length = 0;

  p.batch.withDocBatch(p.editor, () => {
    for (let i = 10; i < 60; i += 1) {
      p.editor.children[i].h = 150;
      p.touch(p.editor.children[i]);
    }
    assert.equal(p.raf.length, 0, "zero rAF scheduled while batch is active");
  });
  assert.equal(p.raf.length, 1, "exactly 1 rAF scheduled when outermost batch closes");
  p.flush();
  assert.equal(p.raf.length, 0);
});

test("doc-batch coalescing: doc-page-frame, doc-word-tabs, doc-word-math, doc-word-count, doc-dialogs-ext, doc-ribbon-identical coalesce during batch", () => {
  const rafQueue = [];
  const observers = [];
  class TrackingObserver {
    constructor(cb) { this.cb = cb; this.pending = []; observers.push(this); }
    observe() {}
    disconnect() {}
    takeRecords() { return this.pending.splice(0); }
    fire(records) { this.cb(records); }
  }

  const env = {
    MutationObserver: TrackingObserver,
    requestAnimationFrame: (fn) => rafQueue.push(fn),
    getComputedStyle: () => ({ paddingRight: "0", paddingLeft: "0", borderLeftWidth: "0" }),
    getSelection: () => null,
  };
  loadUiModule(UI("doc-batch.js"), env);
  const batch = env.__CONSORSOFFICE_DOC_BATCH__;

  // 1) doc-word-math
  let mathHydrateQueries = 0;
  const mathEditor = {
    dataset: {},
    ownerDocument: { createTextNode: (t) => ({ nodeType: 3, nodeValue: t }) },
    querySelectorAll: () => { mathHydrateQueries += 1; return []; },
  };
  loadUiModule(UI("doc-word-math.js"), env);
  env.__CONSORSOFFICE_DOC_WORD_MATH__.watch(mathEditor);
  const mathObs = observers.at(-1);
  rafQueue.length = 0;
  mathHydrateQueries = 0;
  batch.withDocBatch(mathEditor, () => {
    for (let i = 0; i < 15; i += 1) mathObs.fire([{ type: "childList", target: mathEditor }]);
    assert.equal(rafQueue.length, 0, "doc-word-math schedules 0 rAFs inside batch");
  });
  assert.equal(rafQueue.length, 1, "doc-word-math schedules 1 coalesced rAF on batch end");
  rafQueue.splice(0).forEach((fn) => fn());
  assert.equal(mathHydrateQueries, 1);

  // 2) doc-word-tabs
  const tabEditor = {
    dataset: { eoDefaults: "{}" },
    ownerDocument: {},
    childNodes: [],
    querySelectorAll: () => [],
    addEventListener() {},
  };
  env.__CONSORSOFFICE_DOC_WORD_BLOCKS__ = { decodeTabs: () => [] };
  env.__CONSORSOFFICE_DOC_WORD_COMMANDS__ = { register() {}, run() {} };
  loadUiModule(UI("doc-word-tabs.js"), env);
  env.__CONSORSOFFICE_DOC_WORD_TABS__.watch({ editor: tabEditor });
  const tabObs = observers.at(-1);
  rafQueue.splice(0).forEach((fn) => fn());
  batch.withDocBatch(tabEditor, () => {
    for (let i = 0; i < 10; i += 1) tabObs.fire([{ type: "childList", target: tabEditor, addedNodes: [] }]);
    assert.equal(rafQueue.length, 0, "doc-word-tabs schedules 0 rAFs inside batch");
  });
  assert.equal(rafQueue.length, 1, "doc-word-tabs schedules 1 coalesced rAF on batch end");
  rafQueue.splice(0).forEach((fn) => fn());

  // 3) doc-page-frame
  const frameEditor = {
    nodeType: 1,
    tagName: "ARTICLE",
    dataset: {},
    children: [],
    style: { getPropertyValue: () => "", setProperty() {}, removeProperty() {} },
    classList: { contains: () => false },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    removeAttribute() {},
  };
  loadUiModule(UI("doc-page-frame.js"), env);
  const frame = env.__CONSORSOFFICE_CREATE_DOC_PAGE_FRAME__({
    document: { getElementById: () => null, querySelector: () => null, addEventListener() {}, removeEventListener() {} },
    env,
  });
  frame.attach(frameEditor, null);
  const frameObs = observers.at(-1);
  rafQueue.splice(0).forEach((fn) => fn());
  batch.withDocBatch(frameEditor, () => {
    for (let i = 0; i < 10; i += 1) frameObs.fire([{ type: "childList", target: frameEditor, addedNodes: [], removedNodes: [] }]);
    assert.equal(rafQueue.length, 0, "doc-page-frame schedules 0 rAFs inside batch");
  });
  assert.equal(rafQueue.length, 1, "doc-page-frame schedules 1 coalesced rAF on batch end");
  rafQueue.splice(0).forEach((fn) => fn());

  // 4) doc-word-count defers invalidation during batch and updates accurately after batch end
  let ancestorChecks = 0;
  const txt = { nodeType: 3, nodeValue: "하나 둘", parentElement: null };
  const para = {
    nodeType: 1,
    tagName: "P",
    dataset: {},
    childNodes: [txt],
    parentElement: null,
    matches: () => { ancestorChecks += 1; return true; },
  };
  txt.parentElement = para;
  const wcRoot = {
    nodeType: 1,
    dataset: {},
    childNodes: [para],
    querySelectorAll: () => [para],
  };
  para.parentElement = wcRoot;
  loadUiModule(UI("doc-word-count.js"), env);
  const wc = env.__CONSORSOFFICE_DOC_WORD_COUNT__;
  assert.equal(wc.count(wcRoot, { lines: false }).words, 2);
  const wcObs = observers.at(-1);
  ancestorChecks = 0;
  batch.withDocBatch(wcRoot, () => {
    for (let i = 0; i < 20; i += 1) {
      txt.nodeValue = "하나 둘 셋 " + i;
      wcObs.fire([{ type: "characterData", target: txt }]);
    }
    assert.equal(ancestorChecks, 0, "doc-word-count defers DOM ancestor traversal while batch is active");
  });
  assert.equal(wc.count(wcRoot, { lines: false }).words, 4, "doc-word-count reflects mutated text after batch end");

  // 5) doc-dialogs-ext (eoChartWatch)
  let chartScans = 0;
  const chartEditor = {
    dataset: {},
    addEventListener() {},
    querySelectorAll: () => { chartScans += 1; return []; },
  };
  loadUiModule(UI("doc-dialogs-ext.js"), env);
  env.__CONSORSOFFICE_CREATE_DOC_DIALOGS_EXT__({
    document: {
      getElementById: (id) => (id === "doc-editor" ? chartEditor : null),
      querySelectorAll: () => [],
    },
    getDocRuns: () => null,
    getDocTable: () => null,
    insertTextAtSelection: () => false,
    withDocStyleUndo: (fn) => fn(),
    computeSmartStats() {},
    renderModuleOutline() {},
    getActiveModule: () => "DOC",
    openToolDialog() {},
    closeDialog() {},
    setFeedback() {},
  });
  const chartObs = observers.at(-1);
  rafQueue.splice(0).forEach((fn) => fn());
  chartScans = 0;
  batch.withDocBatch(chartEditor, () => {
    for (let i = 0; i < 12; i += 1) chartObs.fire([{ type: "childList", target: chartEditor }]);
    assert.equal(rafQueue.length, 0, "doc-dialogs-ext chart watch schedules 0 rAFs inside batch");
  });
  assert.equal(rafQueue.length, 1, "doc-dialogs-ext chart watch schedules 1 coalesced rAF on batch end");
  rafQueue.splice(0).forEach((fn) => fn());
  assert.equal(chartScans, 1);

  // 6) doc-ribbon-identical
  let ribbonSyncs = 0;
  const ribbonEditor = {
    dataset: {},
    addEventListener() {},
  };
  const ribbonDocListeners = new Map();
  const ribbonEnv = {
    MutationObserver: TrackingObserver,
    requestAnimationFrame: (fn) => rafQueue.push(fn),
    __CONSORSOFFICE_DOC_BATCH__: batch,
    __CONSORSOFFICE_RIBBON_TABS__: { scheduleSync: () => { ribbonSyncs += 1; } },
    document: {
      getElementById: (id) => (id === "doc-editor" ? ribbonEditor : null),
      addEventListener: (type, fn) => ribbonDocListeners.set(type, fn),
    },
  };
  loadUiModule(UI("doc-ribbon-identical.js"), ribbonEnv);
  const ribbonObs = observers.at(-1);
  rafQueue.splice(0).forEach((fn) => fn());
  ribbonSyncs = 0;
  batch.withDocBatch(ribbonEditor, () => {
    for (let i = 0; i < 10; i += 1) ribbonObs.fire([{ type: "childList", target: ribbonEditor }]);
    ribbonDocListeners.get("eo-doc-mutated")?.({});
    assert.equal(rafQueue.length, 0, "doc-ribbon-identical schedules 0 rAFs inside batch");
  });
  assert.equal(rafQueue.length, 1, "doc-ribbon-identical schedules 1 coalesced rAF on batch end");
  rafQueue.splice(0).forEach((fn) => fn());
  assert.equal(ribbonSyncs, 1);
});
