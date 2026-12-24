// PD-736: OS font detection in the hwp-studio font loader measures every candidate in one
// DocumentFragment batch so a single layout answers all width probes.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const LOADER_PATH = path.join(REPO, "apps/hwp-studio/src/core/font-loader.ts");
const CORE_DIR = path.join(REPO, "apps/hwp-studio/src/core") + path.sep;

const RULE_RUNTIME_STUB = [
  "export const FONT_RULE_WEBFONT_ENTRIES = [];",
  "export function getProjectedWebFontRuleIds() { return []; }",
  "export function isCanvasKitSfntPlanned() { return false; }",
  "export function normalizeProjectedFontFamily(name) { return String(name ?? '').trim().toLowerCase(); }",
  "export function projectedSubstituteTargets() { return []; }",
  "export function resolveProjectedCanvasKitFontPlan() { return { sources: [], unavailableFonts: [] }; }",
].join("\n");
const RULE_RUNTIME_URL = `data:text/javascript,${encodeURIComponent(RULE_RUNTIME_STUB)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/core/font-rule-runtime.ts") {
      return { url: RULE_RUNTIME_URL, shortCircuit: true };
    }
    if (
      context.parentURL &&
      context.parentURL.startsWith(pathToFileURL(CORE_DIR).href) &&
      (specifier === "./font-authoring-policy" || specifier === "./pretendard-variable")
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const GENERIC_WIDTHS = { monospace: 300, serif: 420, "sans-serif": 460 };

function sortedFamilies(families) {
  return [...families].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function parseFirstFamily(fontFamily) {
  const trimmed = String(fontFamily ?? "").trim();
  if (!trimmed.startsWith('"')) return { name: "", fallback: trimmed };
  let value = "";
  let index = 1;
  for (; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (char === "\\") {
      index += 1;
      value += trimmed[index] ?? "";
      continue;
    }
    if (char === '"') break;
    value += char;
  }
  const rest = trimmed.slice(index + 1).trim();
  return { name: value, fallback: rest.startsWith(",") ? rest.slice(1).trim() : "" };
}

function createFakeDom(options = {}) {
  const dom = {
    installed: new Map(Object.entries(options.installed ?? {})),
    styleWrites: 0,
    widthReads: 0,
    forcedLayouts: 0,
    fontChecks: [],
    bodyInsertions: [],
    insertedChildCounts: [],
    probeFamilies: [],
    fragmentsCreated: 0,
    throwOnWidthRead: options.throwOnWidthRead ?? false,
    dirty: false,
    body: null,
    markDirty() {
      this.dirty = true;
    },
  };

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName;
      this.parentNode = null;
      this.children = [];
      this.textContent = "";
      const target = {};
      this.style = new Proxy(target, {
        set: (obj, prop, value) => {
          obj[prop] = value;
          dom.styleWrites += 1;
          if (prop === "fontFamily") dom.probeFamilies.push(value);
          if (this.parentNode) dom.markDirty();
          return true;
        },
        get: (obj, prop) => obj[prop] ?? "",
      });
    }

    appendChild(node) {
      if (node instanceof FakeDocumentFragment) {
        dom.bodyInsertions.push(node);
        dom.insertedChildCounts.push(node.children.length);
        for (const child of node.children) {
          child.parentNode = this;
          this.children.push(child);
        }
        node.children = [];
        dom.markDirty();
        return node;
      }
      node.parentNode = this;
      this.children.push(node);
      if (this === dom.body) dom.markDirty();
      return node;
    }

    remove() {
      if (!this.parentNode) return;
      const list = this.parentNode.children;
      const index = list.indexOf(this);
      if (index >= 0) list.splice(index, 1);
      this.parentNode = null;
      dom.markDirty();
    }

    get offsetWidth() {
      dom.widthReads += 1;
      if (dom.throwOnWidthRead) throw new Error("layout unavailable");
      if (dom.dirty) {
        dom.forcedLayouts += 1;
        dom.dirty = false;
      }
      const { name, fallback } = parseFirstFamily(this.style.fontFamily);
      if (name && dom.installed.has(name)) return dom.installed.get(name);
      return GENERIC_WIDTHS[fallback] ?? GENERIC_WIDTHS["sans-serif"];
    }
  }

  class FakeDocumentFragment {
    constructor() {
      this.children = [];
    }

    appendChild(node) {
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
  }

  if (options.body !== null) dom.body = new FakeElement("body");

  dom.document = {
    body: dom.body,
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    createDocumentFragment() {
      dom.fragmentsCreated += 1;
      return new FakeDocumentFragment();
    },
    fonts: {
      check(text) {
        dom.fontChecks.push(text);
        if (options.fontsCheck) return options.fontsCheck(text);
        return dom.fontChecks.length === 1;
      },
    },
  };
  return dom;
}

async function importLoader(caseName) {
  const url = `${pathToFileURL(LOADER_PATH).href}?pd736=${encodeURIComponent(caseName)}`;
  return import(url);
}

test("detectOSFonts measures all candidates in one DocumentFragment batch with one forced layout", async () => {
  const installed = {
    "맑은 고딕": 500,
    "Noto Sans KR": 510,
    "함초롬바탕": 520,
    "사용자 글꼴": 530,
    'Weird "Font"': 540,
    "Back\\slash": 550,
    HY견고딕: 560,
  };
  const dom = createFakeDom({ installed });
  const previousDocument = globalThis.document;
  globalThis.document = dom.document;
  try {
    const loader = await importLoader("batch");
    await loader.loadWebFonts(["맑은 고딕", "HY견고딕", "사용자 글꼴", 'Weird "Font"', "Back\\slash"]);

    assert.deepEqual(
      sortedFamilies(loader.getDetectedOSFonts()),
      sortedFamilies(["Back\\slash", "Noto Sans KR", "Weird \"Font\"", "사용자 글꼴", "맑은 고딕", "함초롬바탕"]),
    );
    assert.equal(dom.fragmentsCreated, 1);
    assert.equal(dom.bodyInsertions.length, 1);
    assert.equal(dom.bodyInsertions[0].constructor.name, "FakeDocumentFragment");
    // 19 OS candidates + 3 custom document names + 2 critical bundled aliases = 24 eligible.
    assert.equal(dom.insertedChildCounts[0], 3 + 24 * 3);
    assert.equal(dom.forcedLayouts, 1);
    assert.equal(dom.dirty, true, "removing the probes marks the tree dirty after the single layout");
    assert.equal(dom.fontChecks.length, 0);
    assert.equal(dom.body.children.length, 0);
    assert.equal(dom.probeFamilies.length, 3 + 24 * 3);
    assert.ok(!dom.probeFamilies.some((family) => family.includes("HY견고딕")));
  } finally {
    globalThis.document = previousDocument;
  }
});

test("a second detection pass skips already detected families and still uses one batch", async () => {
  const dom = createFakeDom({ installed: { "맑은 고딕": 500, "함초롬바탕": 520 } });
  const previousDocument = globalThis.document;
  globalThis.document = dom.document;
  try {
    const loader = await importLoader("twice");
    await loader.loadWebFonts([]);
    assert.equal(dom.forcedLayouts, 1);
    assert.equal(dom.insertedChildCounts[0], 3 + 21 * 3);
    assert.deepEqual(sortedFamilies(loader.getDetectedOSFonts()), sortedFamilies(["맑은 고딕", "함초롬바탕"]));

    await loader.loadWebFonts([]);
    assert.equal(dom.forcedLayouts, 2);
    assert.equal(dom.insertedChildCounts[1], 3 + 19 * 3);
    assert.equal(dom.fragmentsCreated, 2);
    assert.deepEqual(sortedFamilies(loader.getDetectedOSFonts()), sortedFamilies(["맑은 고딕", "함초롬바탕"]));
  } finally {
    globalThis.document = previousDocument;
  }
});

test("without a body the loader falls back to document.fonts.check for every candidate", async () => {
  const dom = createFakeDom({ body: null, fontsCheck: (text) => text === '16px "바탕"' });
  const previousDocument = globalThis.document;
  globalThis.document = dom.document;
  try {
    const loader = await importLoader("no-body");
    await loader.loadWebFonts([]);
    assert.deepEqual([...loader.getDetectedOSFonts()], ["바탕"]);
    assert.equal(dom.fragmentsCreated, 0);
    assert.equal(dom.forcedLayouts, 0);
    assert.equal(dom.fontChecks.length, 21);
  } finally {
    globalThis.document = previousDocument;
  }
});

test("a failed batch measurement cleans up probes and falls back to document.fonts.check", async () => {
  const dom = createFakeDom({ throwOnWidthRead: true, fontsCheck: (text) => text === '16px "돋움"' });
  const previousDocument = globalThis.document;
  globalThis.document = dom.document;
  try {
    const loader = await importLoader("layout-error");
    await loader.loadWebFonts([]);
    assert.deepEqual([...loader.getDetectedOSFonts()], ["돋움"]);
    assert.equal(dom.body.children.length, 0);
    assert.equal(dom.fontChecks.length, 21);
    assert.equal(dom.fragmentsCreated, 1);
  } finally {
    globalThis.document = previousDocument;
  }
});
