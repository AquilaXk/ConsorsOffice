import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

// Deep review P1 regressions: lazy icon decoding, UTF-8 byte-length helper, mention top-K
// coordinate ordering, find index revision cache, and the dependents reverse index.

const ui = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function fakeElement(tag) {
  const el = {
    tagName: tag,
    attrs: {},
    children: [],
    parent: null,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(child) { this.children.push(child); child.parent = this; return child; },
    cloneNode(deep) {
      const copy = fakeElement(this.tag);
      copy.attrs = { ...this.attrs };
      if (deep) {
        copy.children = this.children.map((child) => {
          const cloned = child.cloneNode(true);
          cloned.parent = copy;
          return cloned;
        });
      }
      return copy;
    },
    get firstChild() { return this.children[0] || null; },
    get childNodes() { return this.children; },
    remove() {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) this.parent.children.splice(idx, 1);
      this.parent = null;
    },
  };
  return el;
}

const fakeDocument = {
  createElementNS: (_ns, tag) => fakeElement(tag),
  createElement: (tag) => fakeElement(tag),
};

test("icons.js defers payload decoding until the icon registry or an icon is used", () => {
  const iconsPath = ui("icons.js");
  const originalAtob = globalThis.atob;
  let calls = 0;
  globalThis.atob = (value) => {
    calls += 1;
    return originalAtob(value);
  };
  try {
    const env = {};
    loadUiModule(iconsPath, env);
    assert.equal(calls, 0, "module evaluation must not inflate the base64 payloads");
    const api = env.__CONSORSOFFICE_ICONS__;
    assert.ok(api && Object.isFrozen(api.ICONS));
    assert.ok(calls > 0, "reading ICONS decodes the payloads");
    const first = api.createIcon(fakeDocument, "save");
    const second = api.createIcon(fakeDocument, "save");
    assert.notEqual(first, second, "createIcon returns a fresh node");
    assert.deepEqual(second.attrs, first.attrs);
    assert.equal(second.children[0].attrs.d, first.children[0].attrs.d);
    first.attrs.width = "99";
    assert.equal(api.createIcon(fakeDocument, "save").attrs.width, "16", "cached template is not mutated by a caller");
    assert.throws(() => api.createIcon(fakeDocument, "no-such-icon"), /알 수 없는 아이콘/);
  } finally {
    globalThis.atob = originalAtob;
  }
});

test("copilot-text utf8ByteLength matches TextEncoder for ASCII, CJK, surrogate pairs, and lone surrogates", () => {
  const env = { TextEncoder };
  loadUiModule(ui("copilot-text.js"), env);
  const { utf8ByteLength } = env.__CONSORSOFFICE_COPILOT_TEXT__;
  const encoder = new TextEncoder();
  for (const sample of ["", "abc", "한글", "😀", "\uD800", "가\uDFFF나", "a😀한글b"]) {
    assert.equal(utf8ByteLength(sample), encoder.encode(sample).byteLength, JSON.stringify(sample));
  }
});

test("sheet-layout-objects trimUtf8 cuts multi-byte text at code-point boundaries without TextEncoder", () => {
  const OriginalTextEncoder = globalThis.TextEncoder;
  const referenceEncoder = new OriginalTextEncoder();
  let constructed = 0;
  let encoded = 0;
  class CountingEncoder extends OriginalTextEncoder {
    constructor() {
      super();
      constructed += 1;
    }
    encode(input) {
      encoded += 1;
      return super.encode(input);
    }
  }
  globalThis.TextEncoder = CountingEncoder;
  try {
    const env = {};
    loadUiModule(ui("sheet-layout-objects.js"), env);
    const { trimUtf8 } = env.__CONSORSOFFICE_SHEET_LAYOUT_OBJECTS__;
    const referenceTrim = (str, maxBytes) => {
      const s = String(str ?? "");
      if (s.length * 3 <= maxBytes) return s;
      if (referenceEncoder.encode(s).length <= maxBytes) return s;
      let out = "";
      let used = 0;
      for (const ch of s) {
        const b = referenceEncoder.encode(ch).length;
        if (used + b > maxBytes) break;
        out += ch;
        used += b;
      }
      return out;
    };
    const sample = "한글😀가".repeat(50);
    for (const limit of [0, 2, 3, 4, 5, 6, 7, 10, 99, 649, 650, 651]) {
      assert.equal(trimUtf8(sample, limit), referenceTrim(sample, limit), `limit ${limit}`);
    }
    assert.equal(trimUtf8("😀😀", 3), "");
    assert.equal(trimUtf8("😀😀", 4), "😀");
    assert.equal(trimUtf8("가\uD800나", 5), "가");
    assert.equal(trimUtf8(sample, 1024), sample);
    for (let i = 0; i < 20; i += 1) trimUtf8(sample, 7);
    assert.equal(constructed, 0, "trimUtf8 creates no TextEncoder");
    assert.equal(encoded, 0, "trimUtf8 allocates no TextEncoder buffers");
  } finally {
    globalThis.TextEncoder = OriginalTextEncoder;
  }
});

test("doc-table-runs measures UTF-8 offsets without TextEncoder construction or buffers", () => {
  const OriginalTextEncoder = globalThis.TextEncoder;
  let constructed = 0;
  let encoded = 0;
  class CountingEncoder extends OriginalTextEncoder {
    constructor() {
      super();
      constructed += 1;
    }
    encode(input) {
      encoded += 1;
      return super.encode(input);
    }
  }
  globalThis.TextEncoder = CountingEncoder;
  try {
    const env = {};
    loadUiModule(ui("doc-table-runs.js"), env);
    const api = env.__CONSORSOFFICE_DOC_TABLE_RUNS__;
    const helpers = {
      isSkippedElement: () => false,
      styleFormat: () => ({ bold: true, link: "https://example.test/a" }),
      normalizeAlign: (v) => v || null,
      parseLineSpacing: () => null,
      applyFmtFields: (run, fmt) => ({ ...run, ...fmt }),
      sameFormat: (a, b) => Boolean(a && b && a.bold === b.bold && a.link === b.link),
      textSpec: (v) => ({ tag: "text", text: v }),
      elSpec: (tag, children, style) => ({ tag, children: children || [], style: style || {} }),
      runSpecs: (runs) => runs.map((r) => ({ tag: "text", text: r.text, link: r.link || null })),
      imageSpec: (item) => item,
      cellInlineSpecs: (text) => [{ tag: "text", text }],
    };
    const cell = {
      nodeType: 1,
      tagName: "TD",
      style: {},
      dataset: {},
      childNodes: [{ nodeType: 1, tagName: "P", style: {}, dataset: {}, childNodes: [{ nodeType: 3, nodeValue: "가😀b" }] }],
    };
    const entry = { paragraphs: [{ runs: [{ text: "가😀b" }] }] };
    for (let i = 0; i < 20; i += 1) {
      const save = api.readCellSaveEntry(cell, helpers, null);
      assert.equal(save.text, "가😀b");
      assert.deepEqual(save.links, [{ start: 0, end: 8, url: "https://example.test/a" }]);
      const spec = api.buildCellChildrenSpecs("가😀b", [{ start: 0, end: 7, url: "u" }], entry, [], helpers);
      assert.deepEqual(spec.children, [
        { tag: "text", text: "가😀", link: "u" },
        { tag: "text", text: "b", link: null },
      ]);
    }
    assert.equal(constructed, 0, "cell runs reuse no per-call TextEncoder");
    assert.equal(encoded, 0, "cell run offsets allocate no TextEncoder buffers");
  } finally {
    globalThis.TextEncoder = OriginalTextEncoder;
  }
});

test("copilot mentions take the smallest coordinates in code-unit order without sorting all 10k cells", () => {
  const env = {};
  loadUiModule(ui("sheet-refs.js"), env);
  const refs = env.__CONSORSOFFICE_SHEET_REFS__;
  loadUiModule(ui("copilot-mentions.js"), env);
  const { topCoords, parseCellRef, parseRangeBounds } = env.__CONSORSOFFICE_COPILOT_MENTIONS__;
  const keys = [];
  for (let c = 1; c <= 100; c += 1) {
    for (let r = 1; r <= 100; r += 1) keys.push(refs.refOf(r, c));
  }
  const sorted = keys.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(topCoords(keys, 40), sorted.slice(0, 40));
  assert.deepEqual(topCoords(keys, 12), sorted.slice(0, 12));
  assert.deepEqual(parseCellRef("$b$2"), { row: 2, col: 2 });
  assert.equal(parseCellRef("ZZZZ1"), null);
  assert.deepEqual(parseRangeBounds("B2:A1"), { r1: 1, r2: 2, c1: 1, c2: 2 });
});

test("find core revision changes only when blocks change, and same-block sync is a no-op", () => {
  const env = {};
  loadUiModule(ui("find-core.js"), env);
  const core = env.__CONSORSOFFICE_FIND_CORE__;
  const index = core.createFindIndex();
  const blocks = Array.from({ length: 200 }, (_, i) => ({ id: "b" + i, text: "apple " + i }));
  index.setBlocks(blocks);
  const rev1 = index.revision();
  assert.ok(rev1 > 0);
  index.setBlocks(blocks.map((b) => ({ ...b })));
  assert.equal(index.revision(), rev1, "identical blocks keep the revision");
  index.updateBlock("b1", "apple 1");
  assert.equal(index.revision(), rev1, "same text keeps the revision");
  index.updateBlock("b1", "banana 1");
  assert.ok(index.revision() > rev1, "changed text advances the revision");
  const rev2 = index.revision();
  const matcher = core.buildMatcher({ query: "banana" });
  assert.equal(index.search(matcher).total, 1);
  assert.equal(index.revision(), rev2, "search alone does not invalidate the cached result");
});

test("dependents reverse index walks a multi-level chain and still bounds expansion", () => {
  const env = {};
  loadUiModule(ui("sheet-special-cells.js"), env);
  const special = env.__CONSORSOFFICE_SHEET_SPECIAL_CELLS__;
  const cells = {};
  for (let row = 1; row <= 20; row += 1) {
    cells[row + ",1"] = { formula: row === 1 ? "=1" : "=A" + (row - 1), value: String(row) };
  }
  const used = Object.keys(cells).map((key) => key.split(",").map(Number));
  const at = (row, col) => cells[row + "," + col];
  const view = {
    maxRows: 1048576,
    maxCols: 16384,
    usedRows: 20,
    usedCols: 1,
    sheetName: "Sheet1",
    forEachEntry: (visit) => used.forEach(([row, col]) => visit(row, col, at(row, col))),
    forEachNote: () => {},
    isFilled: (row, col) => Boolean(at(row, col)?.formula) || (at(row, col)?.value ?? "") !== "",
    hasNote: () => false,
    rowHidden: () => false,
    colHidden: () => false,
    arrayAt: () => null,
    inferTag: (raw) => (raw !== "" && !Number.isNaN(Number(raw)) ? "n" : "s"),
  };
  const all = special.findSpecial({ ...view, allLevels: true }, { kind: "dependents", active: { row: 1, col: 1 } });
  assert.deepEqual(all.ranges, [{ r1: 2, c1: 1, r2: 20, c2: 1 }]);
  const one = special.findSpecial({ ...view, allLevels: false }, { kind: "dependents", active: { row: 1, col: 1 } });
  assert.deepEqual(one.ranges, [{ r1: 2, c1: 1, r2: 2, c2: 1 }]);
  const big = { ...view, allLevels: true, forEachEntry: (visit) => visit(1, 1, { formula: "=A2:A1048576" }) };
  assert.equal(special.findSpecial(big, { kind: "dependents", active: { row: 2, col: 1 } }).error, "scope");
});

function fakeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) { for (const name of names) set.add(name); },
    remove(...names) { for (const name of names) set.delete(name); },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    },
    contains: (name) => set.has(name),
    values: () => [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}

function fakeStyle() {
  const props = new Map();
  return {
    setProperty(name, value) { props.set(name, String(value)); },
    getPropertyValue(name) { return props.get(name) || ""; },
    removeProperty(name) { props.delete(name); },
    entries: () => [...props.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  };
}

test("sheet-rules fxAtCoord reads 1-based coordinates and paintTd prefers them over the ref string", () => {
  const env = {
    __CONSORSOFFICE_SHEET_UTILS__: {
      base64ToBytes: (text) => Uint8Array.from(Buffer.from(text, "base64")),
      getDate1904: () => false,
    },
    atob: (text) => Buffer.from(text, "base64").toString("binary"),
  };
  loadUiModule(ui("sheet-rules.js"), env);
  const rules = env.__CONSORSOFFICE_SHEET_RULES__;
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32LE(0, 0);
  bytes.writeUInt32LE(2 | (1 << 18), 4);
  bytes.writeUInt32LE(0, 8);
  rules.applyPacked("Sheet1", { pal: [0xff0000], w: bytes.toString("base64") }, true);
  assert.equal(rules.fxAtCoord("Sheet1", 1, 3)?.bg, "#ff0000");
  assert.equal(rules.fxAt("Sheet1", "C1")?.bg, "#ff0000");
  assert.equal(rules.fxAtCoord("Sheet1", 0, 3), undefined);
  assert.equal(rules.fxAtCoord("Other", 1, 3), undefined);
  const makeTd = (row, col, ref) => ({
    _row: row, _col: col, dataset: { cell: ref }, textContent: "", style: fakeStyle(), classList: fakeClassList(),
  });
  const byCoord = makeTd(1, 3, "Z9");
  rules.paintTd(byCoord, "Sheet1");
  assert.equal(byCoord.dataset.cf, "1", "the grid's 1-based coordinates pick C1 even with another ref string");
  const byRef = makeTd(0, 0, "C1");
  rules.paintTd(byRef, "Sheet1");
  assert.equal(byRef.dataset.cf, "1", "cells without coordinates still parse the ref string");
  const empty = makeTd(2, 2, "B2");
  rules.paintTd(empty, "Sheet1");
  assert.equal(empty.dataset.cf, undefined);
  rules.replaceAll({});
});

test("sheet-freeze paint skips unchanged rows, accepts tbody rows, and clears pins when unfrozen", () => {
  const env = {};
  loadUiModule(ui("sheet-refs.js"), env);
  loadUiModule(ui("sheet-freeze.js"), env);
  const refs = env.__CONSORSOFFICE_SHEET_REFS__;
  let freeze = { rows: 1, cols: 1 };
  const layoutApi = { freezeOf: () => freeze, rowHidden: () => false, colHidden: () => false, version: () => 1 };
  const makeFreeze = () => env.__CONSORSOFFICE_CREATE_SHEET_FREEZE__({
    layoutApi, getSheetName: () => "Sheet1", rowTop: (r) => (r - 1) * 22, colLeft: (c) => (c - 1) * 72,
    headH: () => 19, rowHeadW: () => 28, maxRows: refs.MAX_ROWS, maxCols: refs.MAX_COLS,
  });
  const build = () => {
    const rows = [];
    for (let r = 1; r <= 3; r += 1) {
      const tr = { tagName: "TR", dataset: { row: String(r) }, children: [{ tagName: "TH", style: {}, classList: fakeClassList() }] };
      for (let c = 1; c <= 4; c += 1) tr.children.push({ tagName: "TD", _col: c, style: {}, classList: fakeClassList() });
      rows.push([r, tr]);
    }
    const head = { children: Array.from({ length: 4 }, (_, i) => ({ dataset: { col: refs.colName(i + 1) }, style: {}, classList: fakeClassList() })) };
    return { rows, head, tbody: { children: rows.map(([, tr]) => tr) } };
  };
  const stateOf = (x) => JSON.stringify({
    head: x.head.children.map((th) => [th.style.left || "", th.classList.values()]),
    rows: x.rows.map(([r, tr]) => [r, tr.children.map((el) => [el.style.top || "", el.style.left || "", Boolean(el._pinned), el.classList.values()])]),
  });
  const pairs = build();
  const tbody = build();
  const a = makeFreeze();
  const b = makeFreeze();
  const view = { layout: true };
  a.paint(pairs.head, pairs.rows, view);
  b.paint(tbody.head, tbody.tbody, view);
  assert.equal(stateOf(pairs), stateOf(tbody), "pair rows and tbody rows paint the same pins");
  assert.equal(tbody.rows[0][1].children[1].classList.contains("frozen-row"), true);
  assert.equal(tbody.rows[1][1].children[1].classList.contains("frozen-col"), true);
  freeze = { rows: true, cols: 500 };
  assert.deepEqual(a.counts(), { rows: 0, cols: 100 }, "bad types freeze no row and columns stay capped");
  freeze = { rows: -2, cols: "3" };
  assert.deepEqual(a.counts(), { rows: 0, cols: 0 }, "negative and string counts freeze nothing");
  freeze = { rows: 2000, cols: 0 };
  assert.deepEqual(a.counts(), { rows: 1000, cols: 0 }, "an oversized row count stays capped");
  freeze = { rows: 2, cols: 0 };
  a.paint(pairs.head, pairs.rows, view);
  assert.equal(pairs.rows[1][1].children[1].classList.contains("frozen-row"), true);
  assert.equal(pairs.rows[1][1].children[2].classList.contains("frozen-col"), false);
  assert.equal(pairs.rows[0][1].children[1].classList.contains("frozen-col"), false);
  freeze = null;
  a.paint(pairs.head, pairs.rows, view);
  assert.equal(pairs.rows[1][1].children[1].classList.contains("frozen-row"), false);
  assert.equal(pairs.rows[1][1].children[1].style.top, "");
  assert.equal(pairs.rows[0][1].children[2].classList.contains("frozen-col"), false);
  assert.equal(pairs.head.children[0].classList.contains("frozen-col"), false);
});

test("paintSpillArea marks only the spill border, clears it when the selection leaves, and skips unchanged paints", () => {
  const env = { __CONSORSOFFICE_SHEET_UTILS__: { normalizeFormattedNumericCell: (s) => String(s).trim() } };
  loadUiModule(ui("sheet-refs.js"), env);
  loadUiModule(ui("sheet-spill.js"), env);
  loadUiModule(ui("sheet-selection-chrome.js"), env);
  const refs = env.__CONSORSOFFICE_SHEET_REFS__;
  const cells = [];
  for (let r = 1; r <= 5; r += 1) for (let c = 1; c <= 5; c += 1) cells.push({ _row: r, _col: c, classList: fakeClassList() });
  const entries = { A1: { value: "1", formula: "=SEQUENCE(2,2)", spillRows: 2, spillCols: 2 } };
  for (const ref of ["B1", "A2", "B2"]) entries[ref] = { value: "x", formula: "", spillOf: "A1" };
  const counts = { iter: 0, qsa: 0, qs: 0 };
  const tbody = {
    querySelector: (sel) => { counts.qs += 1; return sel.includes("spill-") ? cells.find((td) => td.classList.contains("spill-t")) || null : null; },
    querySelectorAll: (sel) => { counts.qsa += 1; return sel === "td[data-cell]" ? cells : cells.filter((td) => td.classList.contains("spill-t")); },
  };
  const document = {
    getElementById: () => null,
    querySelector: (sel) => (sel === "#pane-sheet tbody" ? tbody : null),
    querySelectorAll: () => [],
  };
  const sel = { ar: 5, ac: 5, cr: 5, cc: 5 };
  const view = { r0: 1, r1: 5, c0: 1, c1: 5, fr: 0, fc: 0, layout: true };
  let withGridMap = true;
  const grid = {
    refOf: refs.refOf,
    parseRef: refs.parseRef,
    getView: () => view,
    paintSelectionRange: () => {},
  };
  Object.defineProperty(grid, "forEachMaterializedTd", {
    get: () => (withGridMap ? (cb) => { counts.iter += 1; for (const td of cells) cb(td); } : undefined),
  });
  const chrome = env.__CONSORSOFFICE_CREATE_SHEET_SELECTION_CHROME__({
    document,
    api: { getEntry: (ref) => entries[ref], getSheetName: () => "Sheet1", onSelectionChanged: () => {} },
    grid, sel, protectApi: null, point: { holdsBar: () => false, refresh: () => {} },
    fill: { sync: () => {} }, getRange: () => ({ r1: sel.ar, r2: sel.cr, c1: sel.ac, c2: sel.cc }),
    stateOf: () => null, tdAt: () => null,
  });
  const marked = () => cells.filter((td) => td.classList.values().length > 0).map((td) => [td._row, td._col]);
  chrome.paintSelection();
  assert.deepEqual([counts.iter, counts.qsa, counts.qs], [0, 0, 0], "a sheet without spills touches no cells");
  sel.ar = 1; sel.ac = 1; sel.cr = 1; sel.cc = 1;
  chrome.paintSelection();
  assert.deepEqual(marked(), [[1, 1], [1, 2], [2, 1], [2, 2]]);
  assert.equal(counts.iter, 1);
  sel.ar = 2; sel.ac = 2; sel.cr = 2; sel.cc = 2;
  chrome.paintSelection();
  assert.equal(counts.iter, 1, "moving inside the same spill area does not repaint the grid");
  assert.deepEqual(marked(), [[1, 1], [1, 2], [2, 1], [2, 2]]);
  sel.ar = 5; sel.ac = 5; sel.cr = 5; sel.cc = 5;
  chrome.paintSelection();
  assert.deepEqual(marked(), []);
  assert.equal(counts.iter, 1, "leaving a spill clears the marked cells without scanning");
  // Without the grid's cell map the same paint falls back to the tbody query.
  withGridMap = false;
  sel.ar = 1; sel.ac = 2; sel.cr = 1; sel.cc = 2;
  chrome.paintSelection();
  assert.equal(counts.qsa, 1);
  assert.deepEqual(marked(), [[1, 1], [1, 2], [2, 1], [2, 2]]);
});
