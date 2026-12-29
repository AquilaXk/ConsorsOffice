import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function makeStubEl(tag, id = "") {
  const attrs = new Map();
  const styles = new Map();
  const listeners = new Map();
  const children = [];
  let className = "";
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
    offsetWidth: 400,
    offsetHeight: 32,
    clientWidth: 800,
    clientHeight: 500,
    scrollTop: 0,
    scrollLeft: 0,
    width: 0,
    height: 0,
    get firstChild() { return children[0] || null; },
    get nextSibling() {
      if (!el.parentElement) return null;
      const idx = el.parentElement.children.indexOf(el);
      return idx >= 0 ? el.parentElement.children[idx + 1] || null : null;
    },
    get className() { return className; },
    set className(v) { className = String(v || ""); },
    classList: {
      add: (...cls) => {
        const set = new Set(className.split(/\s+/).filter(Boolean));
        cls.forEach((c) => set.add(c));
        className = [...set].join(" ");
      },
      remove: (...cls) => {
        const set = new Set(className.split(/\s+/).filter(Boolean));
        cls.forEach((c) => set.delete(c));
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
      get width() { return styles.get("width") || ""; },
      set width(v) { styles.set("width", String(v)); },
      get height() { return styles.get("height") || ""; },
      set height(v) { styles.set("height", String(v)); },
      get left() { return styles.get("left") || ""; },
      set left(v) { styles.set("left", String(v)); },
      get top() { return styles.get("top") || ""; },
      set top(v) { styles.set("top", String(v)); },
      get fontWeight() { return styles.get("font-weight") || ""; },
      set fontWeight(v) { styles.set("font-weight", String(v)); },
      get fontStyle() { return styles.get("font-style") || ""; },
      set fontStyle(v) { styles.set("font-style", String(v)); },
      get textDecoration() { return styles.get("text-decoration") || ""; },
      set textDecoration(v) { styles.set("text-decoration", String(v)); },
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
      for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev);
    },
    appendChild: (child) => {
      if (child.nodeType === 11) {
        const moved = [...child.children];
        child.children.length = 0;
        for (const c of moved) el.appendChild(c);
        return child;
      }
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
    removeChild: (child) => {
      const idx = children.indexOf(child);
      if (idx >= 0) {
        children.splice(idx, 1);
        child.parentElement = null;
      }
      return child;
    },
    replaceChildren: (...next) => {
      for (const old of children) old.parentElement = null;
      children.length = 0;
      for (const c of next) el.appendChild(c);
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
    querySelectorAll: (sel) => {
      const out = [];
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const matchOne = (node, p) => {
        if (node.nodeType !== 1) return false;
        if (p.startsWith("#")) return node.id === p.slice(1);
        if (p.startsWith(".")) return node.classList.contains(p.slice(1));
        if (p.startsWith(":scope > canvas.")) {
          return node.parentElement === el && node.tagName === "CANVAS" && node.classList.contains(p.slice(":scope > canvas.".length));
        }
        const attrMatch = /^([a-z*]*)\[([^\]=]+)(?:="([^"]*)")?\]$/i.exec(p);
        if (attrMatch) {
          const [, tagName, attrName, attrVal] = attrMatch;
          if (tagName && tagName !== "*" && node.tagName.toLowerCase() !== tagName.toLowerCase()) return false;
          const dsKey = attrName.startsWith("data-")
            ? attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
            : null;
          const actual = dsKey ? node.dataset?.[dsKey] : node.getAttribute(attrName);
          if (attrVal === undefined) return actual !== undefined && actual !== null;
          return String(actual) === attrVal;
        }
        const clsMatch = /^([a-z]+)\.([a-z0-9_-]+)$/i.exec(p);
        if (clsMatch) {
          return node.tagName.toLowerCase() === clsMatch[1].toLowerCase() && node.classList.contains(clsMatch[2]);
        }
        return node.tagName.toLowerCase() === p.toLowerCase();
      };
      const walk = (node) => {
        for (const c of node.children || []) {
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
    focus: () => { el._focused = true; },
    click: () => el.dispatchEvent({ type: "click", target: el, stopPropagation() {}, preventDefault() {} }),
    getBoundingClientRect: () => ({ left: 40, top: 60, width: el.offsetWidth || 400, height: el.offsetHeight || 24, right: 440, bottom: 84 }),
    _styles: styles,
  };
  return el;
}

function makeTextNode(data) {
  const node = {
    nodeType: 3,
    data: String(data ?? ""),
    parentElement: null,
    get parentNode() { return node.parentElement; },
    get textContent() { return node.data; },
    set textContent(v) { node.data = String(v ?? ""); },
    remove() {
      if (node.parentElement) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
        node.parentElement = null;
      }
    },
  };
  return node;
}

function collectText(el) {
  if (!el) return "";
  if (el.nodeType === 3) return el.data;
  if (el.children.length === 0) return el.textContent || "";
  return el.children.map((c) => collectText(c)).join("");
}

function makeStubDoc() {
  const body = makeStubEl("body");
  const docEl = makeStubEl("html");
  docEl.appendChild(body);
  const byId = new Map();
  const docListeners = new Map();
  const doc = {
    body,
    documentElement: docEl,
    activeElement: null,
    adoptedStyleSheets: [],
    createElement: (tag) => makeStubEl(tag),
    createTextNode: (data) => makeTextNode(data),
    createDocumentFragment: () => {
      const frag = makeStubEl("#fragment");
      frag.nodeType = 11;
      return frag;
    },
    getElementById: (id) => (byId.has(id) ? byId.get(id) : body.querySelector("#" + id)),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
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

test("P0-3: sheet-grid setPersistentDraw auto-redraws shadow diff on scroll & resize and clears cleanly", () => {
  const rafQueue = [];
  const roCallbacks = [];
  const doc = makeStubDoc();
  const vp = makeStubEl("div", "sheet-viewport");
  vp.clientWidth = 800;
  vp.clientHeight = 400;
  vp.scrollTop = 0;
  vp.scrollLeft = 0;
  doc.body.appendChild(vp);
  doc._registerId("sheet-viewport", vp);

  const canvasDrawLog = [];
  const origCreateEl = doc.createElement;
  doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (String(tag).toLowerCase() === "canvas") {
      const ctx = {
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        font: "",
        textBaseline: "",
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        measureText: (t) => ({ width: String(t).length * 7 }),
        fillText() {},
        fillRect(x, y, w, h) {
          canvasDrawLog.push({ kind: "fill", x, y, w, h, scrollTop: vp.scrollTop, vpW: vp.clientWidth, vpH: vp.clientHeight });
        },
        strokeRect(x, y, w, h) {
          canvasDrawLog.push({ kind: "stroke", x, y, w, h, scrollTop: vp.scrollTop, vpW: vp.clientWidth, vpH: vp.clientHeight });
        },
      };
      el.getContext = () => ctx;
    }
    return el;
  };

  const env = {
    devicePixelRatio: 2,
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    setTimeout: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    clearTimeout: () => {},
    ResizeObserver: class {
      constructor(cb) { roCallbacks.push(cb); }
      observe() {}
      disconnect() {}
    },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  };

  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("sheet-grid-text.js"), env);
  loadUiModule(UI("sheet-grid-selection.js"), env);
  loadUiModule(UI("sheet-grid-layout-paint.js"), env);
  loadUiModule(UI("sheet-row-height.js"), env);
  loadUiModule(UI("sheet-grid.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  loadUiModule(UI("copilot-sweep.js"), env);
  loadUiModule(UI("copilot-preview.js"), env);

  const grid = env.__CONSORSOFFICE_CREATE_SHEET_GRID__({
    document: doc,
    getSheetName: () => "Sheet1",
    getEntry: () => null,
    getExtent: () => ({ rows: 500, cols: 12 }),
    getCursor: () => ({ row: 1, col: 1 }),
    hooks: {},
    getMap: () => ({}),
  });
  grid.install();
  const overlay = grid.getCanvasOverlay();
  assert.equal(typeof overlay.setPersistentDraw, "function", "overlayApi exposes setPersistentDraw");

  const preview = env.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__({
    document: doc,
    win: env,
    docBlocksOf: () => [],
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    sheetDataStore: { Sheet1: {} },
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => ({ getCanvasOverlay: () => overlay }),
  });

  const flushRaf = () => {
    let guard = 0;
    while (rafQueue.length > 0 && guard < 16) {
      guard += 1;
      const fn = rafQueue.shift();
      fn();
    }
  };

  // Stage a range patch spanning rows 2..200 in col B.
  preview.stageShadowPatch({
    runId: "r-persist",
    aiBaseRev: 1,
    module: "SHEET",
    sheet: "Sheet1",
    totalChanged: 199,
    operations: [{ kind: "sheet.apply_range_formula", sheet: "Sheet1", range: "B2:B200", formula: "=A2*2" }],
  });
  flushRaf();
  const initialRects = canvasDrawLog.filter((d) => d.kind === "stroke" && d.w === 71);
  assert.ok(initialRects.length > 0, "initial persistent shadow draw paints cell diff rects");
  const firstYAtTop = initialRects[0].y;

  // Scroll viewport down by 220px (10 rows) -> persistent overlay redraws automatically at shifted rows.
  canvasDrawLog.length = 0;
  vp.scrollTop = 220;
  vp.dispatchEvent({ type: "scroll" });
  assert.ok(rafQueue.length > 0, "scroll schedules persistent overlay redraw");
  flushRaf();
  const afterScrollRects = canvasDrawLog.filter((d) => d.kind === "stroke" && d.w === 71);
  assert.ok(afterScrollRects.length > 0, "shadow diff rects remain drawn after scroll");
  assert.equal(afterScrollRects[0].scrollTop, 220);
  // Check top visible cell moved dynamically with scroll (not vanished or stuck offscreen).
  assert.ok(afterScrollRects[0].y >= 19 && afterScrollRects[0].y < 400);
  assert.notEqual(afterScrollRects[0].y, firstYAtTop + 220);

  // Resize viewport -> canvas buffer resizes AND persistent overlay redraws automatically (never vanishes!).
  canvasDrawLog.length = 0;
  vp.clientWidth = 1024;
  vp.clientHeight = 640;
  assert.ok(roCallbacks.length > 0, "ResizeObserver installed on viewport");
  roCallbacks[0]();
  assert.ok(rafQueue.length > 0, "resize schedules persistent overlay redraw");
  flushRaf();
  const afterResizeRects = canvasDrawLog.filter((d) => d.kind === "stroke" && d.w === 71);
  assert.ok(afterResizeRects.length > initialRects.length, "taller viewport repaints more visible rows on resize");

  // Clearing preview clears persistentDraw so subsequent scroll/resize performs zero draws.
  preview.clear();
  canvasDrawLog.length = 0;
  rafQueue.length = 0;
  vp.scrollTop = 440;
  vp.dispatchEvent({ type: "scroll" });
  roCallbacks[0]();
  flushRaf();
  assert.equal(canvasDrawLog.length, 0, "no shadow redraw after preview.clear()");
});

test("P0-3: executeVectorSheetOp uses viewport-windowed mirror (zero 200k JS cell allocation)", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  const sheetOps = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
  assert.equal(typeof sheetOps.syncVisibleViewportFromSession, "function", "exposes syncVisibleViewportFromSession");
  assert.equal(typeof sheetOps.isSessionBackedCell, "function", "exposes isSessionBackedCell");

  const storeData = { Sheet1: Object.create(null) };
  const sheetRowCounts = { Sheet1: 200000 };
  const readViewportCalls = [];
  const mockStore = {
    runVectorOp: async () => ({
      ok: true,
      answer: {
        changedCount: 200000,
        deltaTruncated: true,
        mirrorInvalidated: true,
        deltaCells: Array.from({ length: 32 }, (_, i) => ({
          sheet: "Sheet1",
          cell: `B${i + 1}`,
          raw: `=A${i + 1}*2`,
          value: String((i + 1) * 2),
        })),
        affectedBounds: { sheet: "Sheet1", range: "B1:B200000", row0: 0, col0: 1, row1: 199999, col1: 1 },
      },
    }),
    callSheetAction: async (body) => {
      if (body.sessionAction === "readViewport") {
        readViewportCalls.push(body);
        const cells = [];
        for (let r = body.rowStart; r <= Math.min(body.rowEnd, body.rowStart + 19); r += 1) {
          cells.push({ sheet: "Sheet1", cell: `B${r}`, raw: `=A${r}*2`, value: String(r * 2) });
        }
        return { ok: true, cells };
      }
      return { ok: false };
    },
    markCellsDirty() {},
  };

  const mockController = {
    store: mockStore,
    getCanvasOverlay: () => ({
      getVisibleRowRange: () => ({ r0: 500, r1: 519, c0: 1, c1: 6, frozenRows: 0, frozenCols: 0 }),
    }),
  };

  const res = await sheetOps.executeVectorSheetOp(
    "sheet.apply_range_formula",
    { kind: "sheet.apply_range_formula", sheet: "Sheet1", range: "B1:B200000", formula: "=A1*2" },
    { sheetName: "Sheet1", sheetDataStore: storeData, sheetRowCounts, locations: [], getSheetController: () => mockController },
  );

  assert.equal(res.viaSession, true);
  assert.equal(res.viewportWindowed, true);
  assert.equal(res.changedCount, 200000);
  const allocatedKeys = Object.keys(storeData.Sheet1).length;
  assert.ok(allocatedKeys <= 128, `must NOT allocate 200k JS cell objects (allocated ${allocatedKeys})`);
  assert.equal(readViewportCalls.length, 1, "syncVisibleViewportFromSession invoked readViewport once");
  assert.equal(storeData.Sheet1.B500?.formula, "=A500*2", "visible viewport cell hydrated from session");
  assert.equal(storeData.Sheet1.B150000, undefined, "out-of-viewport row not allocated in JS mirror");
  assert.equal(sheetOps.isSessionBackedCell(storeData, "Sheet1", 150000, 2), true, "out-of-viewport row tracked as session-backed");
});

test("P1-6: Compare >1,024 rows delegates compareColumn without silent truncation and respects visibleRowsOnly + excludeRefs", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("sheet-layout.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  const sheetOps = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;

  // 1. Compare > 1,024 rows (2,500 rows) must NOT truncate at 1,024.
  const storeData = { Sheet1: Object.create(null) };
  storeData.Sheet1.B1 = { value: "전화", formula: "" };
  for (let r = 2; r <= 2501; r += 1) {
    storeData.Sheet1[`B${r}`] = { value: "01012345678", formula: "" };
  }
  const compareOps = sheetOps.toSideBySideCompareOps(
    [{ kind: "sheet.normalize_column", sheet: "Sheet1", range: "B2:B2501", normalizer: "phone_kr" }],
    storeData,
    "Sheet1",
  );
  assert.equal(compareOps[0].action, "insert_cols");
  const normCompareOp = compareOps.find((o) => o.kind === "sheet.normalize_column");
  assert.ok(normCompareOp, "large normalize_column delegates via compareColumn instead of truncating to 1,024 sheet.write cells");
  assert.equal(normCompareOp.compareColumn, "C");
  assert.equal(normCompareOp.range, "B2:B2501");

  // Execute via JS fallback (no session) -> all 2,500 rows normalized into col C, col B untouched!
  const jsRes = await sheetOps.executeVectorSheetOp(
    "sheet.normalize_column",
    normCompareOp,
    { sheetName: "Sheet1", sheetDataStore: storeData, sheetRowCounts: { Sheet1: 2501 }, locations: [] },
  );
  assert.equal(jsRes.changedCount, 2500, "all 2,500 rows processed without 1,024 truncation");
  assert.equal(storeData.Sheet1.C2?.value, "010-1234-5678");
  assert.equal(storeData.Sheet1.C1026?.value, "010-1234-5678", "row 1,026 is not silently dropped");
  assert.equal(storeData.Sheet1.C2501?.value, "010-1234-5678", "row 2,501 is not silently dropped");
  assert.equal(storeData.Sheet1.B2501?.value, "01012345678", "original column preserved untouched");

  // 2. Filter hidden-row protection (default visibleRowsOnly=true when filter hides rows) + excludeRefs.
  const layout = env.__CONSORSOFFICE_SHEET_LAYOUT__;
  layout.setFilter("Sheet1", { range: "A1:B5", hidden: [[3, 3]], criteria: {} });

  const filterStore = {
    Sheet1: {
      B2: { value: "  a  ", formula: "" },
      B3: { value: "  hidden  ", formula: "" },
      B4: { value: "  user_edited  ", formula: "" },
      B5: { value: "  b  ", formula: "" },
    },
  };
  const rustSentPayloads = [];
  await sheetOps.executeVectorSheetOp(
    "sheet.normalize_column",
    { kind: "sheet.normalize_column", sheet: "Sheet1", range: "B2:B5", normalizer: "trim_whitespace", excludeRefs: ["B4"] },
    {
      sheetName: "Sheet1",
      sheetDataStore: filterStore,
      sheetRowCounts: { Sheet1: 12 },
      locations: [],
      sheetStoreHelpers: {
        runVectorOp: async (payload) => {
          rustSentPayloads.push(payload);
          return { ok: true, answer: { changedCount: 2, deltaCells: [] } };
        },
      },
    },
  );
  assert.equal(rustSentPayloads[0].operation.visibleRowsOnly, true, "forwards visibleRowsOnly=true when filter hides rows");
  assert.deepEqual(rustSentPayloads[0].operation.excludeRefs, ["B4"], "forwards excludeRefs to Rust vectorOp");

  // JS fallback also skips hidden row 3 and excluded cell B4!
  const jsFilterStore = {
    Sheet1: {
      B2: { value: "  a  ", formula: "" },
      B3: { value: "  hidden  ", formula: "" },
      B4: { value: "  user_edited  ", formula: "" },
      B5: { value: "  b  ", formula: "" },
    },
  };
  const jsFilterRes = await sheetOps.executeVectorSheetOp(
    "sheet.normalize_column",
    { kind: "sheet.normalize_column", sheet: "Sheet1", range: "B2:B5", normalizer: "trim_whitespace", excludeRefs: ["B4"] },
    { sheetName: "Sheet1", sheetDataStore: jsFilterStore, sheetRowCounts: { Sheet1: 12 }, locations: [] },
  );
  assert.equal(jsFilterRes.changedCount, 2);
  assert.equal(jsFilterStore.Sheet1.B2.value, "a");
  assert.equal(jsFilterStore.Sheet1.B3.value, "  hidden  ", "filtered hidden row 3 must not be overwritten");
  assert.equal(jsFilterStore.Sheet1.B4.value, "  user_edited  ", "excluded user-edited cell B4 must not be overwritten");
  assert.equal(jsFilterStore.Sheet1.B5.value, "b");

  // Explicit visibleRowsOnly: false overrides filter guard and updates hidden row 3.
  const overrideRes = await sheetOps.executeVectorSheetOp(
    "sheet.normalize_column",
    { kind: "sheet.normalize_column", sheet: "Sheet1", range: "B3:B3", normalizer: "trim_whitespace", visibleRowsOnly: false },
    { sheetName: "Sheet1", sheetDataStore: jsFilterStore, sheetRowCounts: { Sheet1: 12 }, locations: [] },
  );
  assert.equal(overrideRes.changedCount, 1);
  assert.equal(jsFilterStore.Sheet1.B3.value, "hidden");
});

test("P0-4 & P1-7: HWP redline/comment/template ops, dynamic cap >2047, >200-para before diff, and keystroke debounce", async () => {
  const timers = new Map();
  let nextTimerId = 1;
  const env = {
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); },
  };
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-ext-ops.js"), env);

  const doc = makeStubDoc();
  let onChangeCb = null;
  const bridgeCalls = [];
  let supportsTemplate = true;
  const totalParagraphs = 5000;
  const hwpHost = {
    usesLegacy: () => false,
    getStatus: () => "ready",
    onChange: (cb) => { onChangeCb = cb; },
    onStatus: () => {},
    call: async (method, params) => {
      bridgeCalls.push({ method, params });
      if (method === "readParagraphRange") {
        const start = Number(params?.startIndex || 0);
        const count = Math.min(200, Number(params?.count || 200));
        const paragraphs = [];
        for (let i = start; i < Math.min(totalParagraphs, start + count); i += 1) {
          paragraphs.push({ index: i, section: 0, paragraph: i, text: `문단원문-${i}`, hasControls: false });
        }
        return {
          documentGeneration: 7,
          pageCount: 120,
          totalParagraphs,
          paragraphs,
          selection: { hasSelection: true, text: "선택", startParagraphIndex: 3000, endParagraphIndex: 3002 },
        };
      }
      if (method === "fillTemplateFields" && !supportsTemplate) {
        throw new Error("unknown method: fillTemplateFields");
      }
      if (method === "suggestRedline" || method === "addComment" || method === "fillTemplateFields" || method === "applyCopilotEdits") {
        return { ok: true, documentGeneration: 8 };
      }
      throw new Error("unknown method: " + method);
    },
  };

  const extOps = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document: doc,
    getHwpHost: () => hwpHost,
    setTimeout: env.setTimeout,
    clearTimeout: env.clearTimeout,
  });

  await extOps.refreshHwpSnapshot();

  // 1. Dynamic cap > 2047: selection at paragraph 3000..3002 is valid!
  const cmdTarget = extOps.getHwpCommandTarget();
  assert.ok(cmdTarget, "selection past paragraph 2047 must NOT be rejected");
  assert.equal(cmdTarget.selection.paragraphEnd, 3002);

  // 2. Keystroke debounce on h.onChange: 12 rapid keystrokes trigger ZERO immediate reads and ONLY 1 debounced read!
  bridgeCalls.length = 0;
  for (let k = 0; k < 12; k += 1) {
    onChangeCb({ payload: { documentGeneration: 8 + k, reason: "text_edit" } });
  }
  assert.equal(
    bridgeCalls.filter((c) => c.method === "readParagraphRange").length,
    0,
    "typing must NOT call readParagraphRange synchronously on every keystroke",
  );
  assert.equal(timers.size, 1, "debounced into single pending timer");
  for (const [, t] of [...timers]) {
    timers.clear();
    await t.fn();
  }
  assert.equal(
    bridgeCalls.filter((c) => c.method === "readParagraphRange" && c.params.startIndex === 0).length,
    1,
    "single debounced head refresh runs after 12-keystroke burst settles",
  );

  // 3. >200-para before diff: paragraph 250 is outside initial 0..199 cache; fetched on demand via readParagraphRange!
  assert.equal(typeof extOps.prefetchHwpBeforeForOps, "function", "exposes prefetchHwpBeforeForOps");
  bridgeCalls.length = 0;
  const op250 = { kind: "doc.replace_span", index: 250, search: "문단원문-250", replace: "수정본-250" };
  await extOps.prefetchHwpBeforeForOps([op250]);
  const diffEntries = [];
  extOps.hwpEntries(op250, diffEntries, (kind, label, before, after, loc, extra) => ({ kind, label, before, after, loc, ...extra }));
  assert.equal(diffEntries[0].before, "문단원문-250", "paragraph 250 before text populated on demand (not blank)");
  assert.equal(diffEntries[0].after, "수정본-250");
  assert.ok(bridgeCalls.some((c) => c.method === "readParagraphRange" && c.params.startIndex <= 250));

  // 4. New HWP bridge operations: doc.suggest_redline, doc.add_comment, hwp.fill_template_fields.
  bridgeCalls.length = 0;
  const applyRes = await extOps.applyHwpOperations([
    { kind: "doc.suggest_redline", paragraphIndex: 2500, targetSpan: "문단원문-2500", replacement: "개정문구", rationaleComment: "법령 개정" },
    { kind: "doc.add_comment", paragraphIndex: 2500, targetSpan: "개정문구", text: "검토 필요" },
    { kind: "hwp.fill_template_fields", fields: [{ name: "수신", value: "기획재정부" }] },
  ]);
  assert.equal(applyRes.applied, true);
  assert.ok(bridgeCalls.some((c) => c.method === "suggestRedline" && c.params.paragraphIndex === 2500));
  assert.ok(bridgeCalls.some((c) => c.method === "addComment" && c.params.paragraphIndex === 2500));
  assert.ok(bridgeCalls.some((c) => c.method === "fillTemplateFields" && c.params.fields && !Array.isArray(c.params.fields) && c.params.fields["수신"] === "기획재정부"));

  // Graceful structured error when bridge lacks method.
  supportsTemplate = false;
  await assert.rejects(
    () => extOps.applyHwpOperations([{ kind: "hwp.fill_template_fields", fields: [{ name: "수신", value: "행정안전부" }] }]),
    (err) => err && err.code === "HWP_BRIDGE_UNSUPPORTED_METHOD" && err.method === "fillTemplateFields",
  );
});

test("P1-8: DOC Track Changes wraps replaced text inside table cells and list items with <del>/<ins>", () => {
  const env = {};
  loadUiModule(UI("copilot-doc-html.js"), env);
  const docHtml = env.__CONSORSOFFICE_COPILOT_DOC_HTML__;

  const doc = makeStubDoc();
  const editor = makeStubEl("div", "doc-editor");
  editor.dataset.eoTrackChanges = "true";

  // 1. Table cell track-changes redline
  const table = makeStubEl("table");
  const tbody = makeStubEl("tbody");
  const tr = makeStubEl("tr");
  const td1 = makeStubEl("td");
  td1.appendChild(doc.createTextNode("매출액"));
  const td2 = makeStubEl("td");
  td2.appendChild(doc.createTextNode("100원"));
  tr.appendChild(td1);
  tr.appendChild(td2);
  tbody.appendChild(tr);
  table.appendChild(tbody);
  editor.appendChild(table);

  docHtml.replaceSpanWithTrackChanges(doc, editor, table, "100원", "200원");
  assert.equal(collectText(td1), "매출액", "sibling table cell untouched");
  const delCell = td2.querySelector("del.eo-rev-del");
  const insCell = td2.querySelector("ins.eo-rev-ins");
  assert.ok(delCell, "table cell contains <del class='eo-rev-del'>");
  assert.ok(insCell, "table cell contains <ins class='eo-rev-ins'>");
  assert.equal(collectText(delCell), "100원");
  assert.equal(collectText(insCell), "200원");
  assert.equal(docHtml.plainActiveTextOfBlock(table), "매출액200원");

  // 2. List item track-changes redline
  const ul = makeStubEl("ul");
  const li1 = makeStubEl("li");
  li1.appendChild(doc.createTextNode("첫째 항목"));
  const li2 = makeStubEl("li");
  li2.appendChild(doc.createTextNode("둘째 항목"));
  ul.appendChild(li1);
  ul.appendChild(li2);
  editor.appendChild(ul);

  docHtml.replaceSpanWithTrackChanges(doc, editor, ul, "둘째", "두 번째");
  assert.equal(collectText(li1), "첫째 항목", "sibling list item untouched");
  assert.equal(collectText(li2.querySelector("del.eo-rev-del")), "둘째");
  assert.equal(collectText(li2.querySelector("ins.eo-rev-ins")), "두 번째");
  assert.equal(docHtml.plainActiveTextOfBlock(ul), "첫째 항목두 번째 항목");

  // 3. Cross-cell span still fails closed.
  assert.throws(
    () => docHtml.replaceSpanWithTrackChanges(doc, editor, table, "매출액200원", "합침"),
    /여러 칸·항목/,
  );
});

test("P1-7 & P1-8: preview paginates past 40 ops and batches DOC overlay reads/writes into single adoptedStyleSheets write", () => {
  const env = {};
  const replaceSyncCalls = [];
  class FakeStyleSheet {
    replaceSync(css) { replaceSyncCalls.push(css); }
  }
  env.CSSStyleSheet = FakeStyleSheet;
  env.getComputedStyle = () => ({
    getPropertyValue: () => "",
    fontSize: "14px",
    lineHeight: "20px",
    marginBottom: "8px",
  });

  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-doc-html.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  loadUiModule(UI("copilot-preview.js"), env);

  const doc = makeStubDoc();
  const preview = env.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__({
    document: doc,
    win: env,
    docBlocksOf: (ed) => ed ? [...ed.children] : [],
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    sheetDataStore: { Sheet1: {} },
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
  });

  // 1. Pagination past 40 ops: 95 cells -> 3 pages (40 + 40 + 15), ops 41..95 inspectable & toggleable.
  const cells = Array.from({ length: 95 }, (_, i) => ({ coord: `A${i + 1}`, raw: `값${i + 1}` }));
  const changes = preview.buildChanges("SHEET", [{ kind: "sheet.write", sheet: "Sheet1", cells }]);
  assert.equal(changes.entries.length, 95, "all 95 entries preserved for pagination (not collapsed at 40)");
  assert.equal(changes.omitted, 0);

  const toggled = [];
  const listEl = preview.renderList(changes, () => {}, {
    onAcceptItem: (entry) => toggled.push(["accept", entry.label]),
    onRejectItem: (entry) => toggled.push(["reject", entry.label]),
    isBusy: () => false,
  });
  const visibleCards = () => listEl.querySelectorAll("section.eo-copilot-change");
  assert.equal(visibleCards().length, 40, "page 1 renders 40 cards");
  const prevBtn = listEl.querySelector('button[data-copilot-page="prev"]');
  const nextBtn = listEl.querySelector('button[data-copilot-page="next"]');
  assert.ok(prevBtn && nextBtn, "pagination controls rendered");
  assert.equal(prevBtn.textContent, "이전 40건");
  assert.equal(nextBtn.textContent, "다음 40건");
  assert.equal(prevBtn.disabled, true);
  assert.equal(nextBtn.disabled, false);

  nextBtn.click();
  assert.equal(visibleCards().length, 40, "page 2 renders entries 41..80");
  assert.equal(visibleCards()[0].querySelector(".eo-copilot-change-label")?.textContent, "A41");
  assert.equal(prevBtn.disabled, false);

  nextBtn.click();
  assert.equal(visibleCards().length, 15, "page 3 renders entries 81..95");
  assert.equal(visibleCards()[0].querySelector(".eo-copilot-change-label")?.textContent, "A81");
  assert.equal(nextBtn.disabled, true);

  // Toggle entry #85 individually on page 3!
  const card85 = visibleCards()[4];
  const reject85 = card85.querySelector('button[data-copilot-item-action="reject"]');
  assert.ok(reject85);
  reject85.click();
  assert.deepEqual(toggled, [["reject", "A85"]]);

  // 2. DOC inline preview read-then-write split: single adoptedStyleSheets write, zero layout thrashing.
  const container = makeStubEl("div", "doc-scroll");
  const editor = makeStubEl("div", "doc-editor");
  container.appendChild(editor);
  doc.body.appendChild(container);
  doc._registerId("doc-editor", editor);

  const opsTimeline = [];
  const origAppend = container.appendChild.bind(container);
  container.appendChild = (child) => {
    opsTimeline.push("write:append");
    if (child.nodeType === 1) {
      Object.defineProperty(child, "offsetHeight", {
        get() {
          opsTimeline.push("read:boxOffsetHeight");
          return 64; // taller than 24px paragraph to trigger pushRule
        },
      });
    }
    return origAppend(child);
  };

  for (let i = 0; i < 8; i += 1) {
    const p = makeStubEl("p");
    p.textContent = `원본 문단 ${i}`;
    p.offsetWidth = 400;
    p.getBoundingClientRect = () => {
      opsTimeline.push("read:targetRect");
      return { left: 40, top: 60 + i * 30, width: 400, height: 24, right: 440, bottom: 84 + i * 30 };
    };
    editor.appendChild(p);
  }

  const docChanges = preview.buildChanges("DOC", [{
    kind: "doc.replace_paragraphs",
    replacements: Array.from({ length: 8 }, (_, i) => ({ index: i, text: `확장된 새 문단 내용 ${i}` })),
  }]);
  replaceSyncCalls.length = 0;
  preview.showDocOverlays(docChanges);

  assert.equal(replaceSyncCalls.length, 1, "adoptedStyleSheets replaceSync called ONCE for all 8 paragraphs");
  assert.equal(replaceSyncCalls[0].split("\n").length, 8, "all 8 push rules batched into single stylesheet write");
  const firstWriteIdx = opsTimeline.indexOf("write:append");
  const lastTargetReadIdx = opsTimeline.lastIndexOf("read:targetRect");
  assert.ok(firstWriteIdx > lastTargetReadIdx, "all target getBoundingClientRect reads complete BEFORE first DOM write");
});

test("P1-6: Formula Audit Bar surfaces sampleDiff drawer, clickable errorSamples jump, coercionWarnings badge, and DOC controls", () => {
  const env = {};
  loadUiModule(UI("copilot-audit-bar.js"), env);
  const doc = makeStubDoc();
  const jumped = [];
  const actions = [];

  const auditBar = env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__.createFormulaAuditBar({
    document: doc,
    win: { innerWidth: 1280, innerHeight: 800 },
    onAccept: () => actions.push("accept"),
    onReject: () => actions.push("reject"),
    onJumpCell: (info) => jumped.push(info),
  });

  const sampleDiff = Array.from({ length: 8 }, (_, i) => ({
    sheet: "Sheet1",
    cell: `B${i + 2}`,
    before: `이전${i + 2}`,
    after: `이후${i + 2}`,
  }));
  const bar = auditBar.show({
    phase: "STAGED_REVIEW",
    formula: "=A2/C2",
    changedCount: 5000,
    canCompare: true,
    sampleDiff,
    errorSamples: [
      { sheet: "Sheet1", cell: "B5", error: "#DIV/0!" },
      { sheet: "Sheet1", cell: "B9", error: "#REF!" },
    ],
    coercionWarnings: [{ sheet: "Sheet1", cell: "B3", reason: "숫자 변환 불가" }],
  });

  // Coercion warnings badge
  const warnEl = bar.querySelector(".eo-copilot-audit-warn");
  assert.equal(warnEl.hidden, false);
  assert.match(warnEl.textContent, /형식 변환 주의 1건/);

  // Collapsible sampleDiff drawer (up to 5 rows + 1 boundary row = 6 rows)
  const drawerToggle = bar.querySelector('button[data-audit-drawer-toggle="true"]');
  const drawer = bar.querySelector("#eo-copilot-audit-drawer");
  assert.ok(drawerToggle && drawer, "sampleDiff drawer toggle and panel rendered");
  assert.equal(drawerToggle.getAttribute("aria-expanded"), "false");
  assert.equal(drawer.hidden, true);
  drawerToggle.click();
  assert.equal(drawerToggle.getAttribute("aria-expanded"), "true");
  assert.equal(drawer.hidden, false);
  const rows = drawer.querySelector("tbody").querySelectorAll("tr");
  assert.equal(rows.length, 6, "displays 5 top rows + 1 boundary row");
  assert.equal(rows[5].dataset.boundary, "true", "last row marked as boundary row");
  assert.match(collectText(rows[5]), /B9/);

  // Clickable errorSamples with concise 1-phrase Korean error label & jump button
  const jumpBtns = bar.querySelectorAll("button[data-audit-jump-cell]");
  assert.equal(jumpBtns.length, 2);
  assert.equal(jumpBtns[0].textContent, "오류 셀로 이동");
  const errRegion = bar.querySelector(".eo-copilot-audit-errors");
  assert.match(collectText(errRegion), /0으로 나누기 오류/);
  assert.match(collectText(errRegion), /잘못된 셀 참조/);
  jumpBtns[0].click();
  assert.deepEqual(jumped[0], { sheet: "Sheet1", cell: "B5", coord: "B5", error: "#DIV/0!", label: "0으로 나누기 오류" });

  // Standard DOC edit controls: 적용 (↵) / 되돌리기 (Esc)
  auditBar.show({
    phase: "STAGED_REVIEW",
    module: "DOC",
    unit: "paragraph",
    changedCount: 3,
    formula: "문단 수정",
  });
  const docBtns = bar.querySelectorAll("button[data-audit-action]");
  assert.deepEqual(docBtns.map((b) => b.dataset.auditAction), ["accept", "reject"]);
  assert.match(collectText(docBtns[0]), /적용/);
  assert.equal(docBtns[0].querySelector(".eo-copilot-audit-kbd")?.textContent, "↵");
  assert.match(collectText(docBtns[1]), /되돌리기/);
  assert.equal(docBtns[1].querySelector(".eo-copilot-audit-kbd")?.textContent, "Esc");
});

test("P1-6: edit-mode tracks sheetRanges & docBlocks conflicts, attaches excludeRefs on keep_mine, and resolves cameraFsm AFTER accept", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  loadUiModule(UI("copilot-camera-fsm.js"), env);
  loadUiModule(UI("copilot-edit-mode.js"), env);

  const editMode = env.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
  const fsmApi = env.__CONSORSOFFICE_COPILOT_CAMERA_FSM__;

  // 1. sheetRanges conflict detection via baseValues vs live sheetDataStore (even without explicit touchedRefs).
  const vecOp = { kind: "sheet.apply_range_formula", sheet: "Sheet1", range: "B2:B100", formula: "=A2*2" };
  const sheetCollision = editMode.detectStagedCollision(
    {
      mod: "SHEET",
      sheet: "Sheet1",
      aiBaseRev: 1,
      operations: [vecOp],
      baseValues: { Sheet1: { B5: "10" } },
    },
    {
      liveEpoch: 2,
      activeSheet: "Sheet1",
      sheetDataStore: { Sheet1: { B5: { value: "99", formula: "" } } },
    },
  );
  assert.equal(sheetCollision.hasCollision, true, "detects sheetRanges conflict via baseValues vs live store");
  assert.equal(sheetCollision.conflictCells[0].coord, "B5");

  // keep_mine attaches excludeRefs onto vector op instead of silently overwriting user-edited cell!
  const filteredSheetOps = editMode.filterConflictingOperations("SHEET", [vecOp], sheetCollision.conflictCells, [], "Sheet1");
  assert.equal(filteredSheetOps.length, 1);
  assert.deepEqual(filteredSheetOps[0].excludeRefs, ["B5"], "vector op carries excludeRefs for keep_mine");

  // 2. docBlocks conflict detection combines touchedBlocks AND baseBlockTexts vs liveBlockTexts.
  const docOps = [
    { kind: "doc.replace_span", index: 0, search: "a", replace: "b" },
    { kind: "doc.replace_span", index: 2, search: "c", replace: "d" },
    { kind: "doc.replace_span", index: 3, search: "e", replace: "f" },
  ];
  const docCollision = editMode.detectStagedCollision(
    {
      mod: "DOC",
      aiBaseRev: 1,
      operations: docOps,
      baseBlockTexts: { 0: "원문0", 2: "원문2", 3: "원문3" },
    },
    {
      liveEpoch: 2,
      touchedBlocks: [0],
      liveBlockTexts: ["원문0", "원문1", "사용자수정2", "원문3"],
    },
  );
  assert.equal(docCollision.hasCollision, true);
  assert.deepEqual(
    docCollision.conflictBlocks.map((b) => b.index).sort((a, b) => a - b),
    [0, 2],
    "tracks both touchedBlocks and baseBlockTexts diff",
  );
  const filteredDocOps = editMode.filterConflictingOperations("DOC", docOps, [], docCollision.conflictBlocks);
  assert.deepEqual(filteredDocOps.map((o) => o.index), [3]);

  // 3. resolveConflict MUST NOT reset cameraFsm to IDLE before calling accept(msg)!
  const cameraFsm = fsmApi.createCameraFsm();
  cameraFsm.startRun({ aiBaseRev: 1, targetLabel: "B2:B100" });
  cameraFsm.completeStaging({ hasConflict: false });

  let phaseDuringApply = null;
  let running = false;
  const applied = [];
  const ctrl = editMode.createChangeReviewController({
    copilotActions: {
      clearPreview() {},
      discardShadow() {},
      fingerprint: (_m, ops) => JSON.stringify(ops),
      verifyFingerprintAsync: async () => true,
      buildChanges: (_m, ops) => ({ entries: ops.map((op) => ({ status: "pending", op })), omitted: 0 }),
      applyOperationsAnimated: async (_m, _mode, ops) => {
        phaseDuringApply = cameraFsm.getState().phase;
        applied.push(ops);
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
    cameraFsm,
  });

  const msg = {
    id: "turn-fsm-1",
    locations: [],
    change: {
      state: "pending",
      phase: "STAGED_REVIEW",
      mod: "SHEET",
      sheet: "Sheet1",
      aiBaseRev: 1,
      operations: [vecOp],
      changes: { entries: [{ status: "pending", op: vecOp }] },
      fingerprint: JSON.stringify([vecOp]),
    },
  };
  ctrl.detectCollision(msg, { liveEpoch: 2, touchedRefs: [{ sheet: "Sheet1", coord: "B5" }] });
  assert.equal(cameraFsm.getState().phase, "CONFLICT_REVIEW");

  await ctrl.resolveConflict(msg, "keep_mine");
  assert.equal(phaseDuringApply, "CONFLICT_REVIEW", "cameraFsm must NOT reset to IDLE before accept() applies operations");
  assert.equal(cameraFsm.getState().phase, "IDLE", "cameraFsm transitions to IDLE after accept() succeeds");
  assert.equal(cameraFsm.getState().lastResolution, "keep_mine");
  assert.deepEqual(applied[0][0].excludeRefs, ["B5"]);
});
