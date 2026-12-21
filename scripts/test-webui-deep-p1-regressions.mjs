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
