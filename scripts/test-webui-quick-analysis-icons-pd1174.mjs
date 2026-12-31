import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-1174: 빠른 분석(서식·차트·합계·표·스파크라인)과 SHEET·SLIDE 미니 도구 모음은 서로 다른 항목이
// 같은 SVG 드로잉을 재사용하지 않는다. 아이콘 이름과 렌더링된 SVG 해시를 대조해 중복을 막는다.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const ICONS_PATH = path.join(REPO, "crates/consorsoffice-app/ui/icons.js");
const QUICK_TABS = ["format", "chart", "sum", "table", "sparkline"];
const QUICK_COUNTS = { format: 13, chart: 11, sum: 5, table: 2, sparkline: 3 };
const CORE_CHARTS = ["column", "bar", "scatter", "line", "pie"];

const makeElement = (tag) => ({
  tag,
  attributes: {},
  children: [],
  setAttribute(name, value) { this.attributes[name] = String(value); },
  appendChild(child) { this.children.push(child); return child; },
});
const fakeDocument = {
  createElementNS: (_ns, tag) => makeElement(tag),
  createElement: (tag) => makeElement(tag),
};

function loadIconsApi() {
  const host = {};
  const previous = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  try {
    new Function(fs.readFileSync(ICONS_PATH, "utf8"))();
    return host.__CONSORSOFFICE_ICONS__;
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = previous;
  }
}

const ICONS = loadIconsApi();
const ATTRS = ["d", "fill", "fill-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "opacity", "stroke-opacity", "transform"];
const pickAttrs = (attrs) => Object.fromEntries(ATTRS.filter((name) => attrs[name] !== undefined).map((name) => [name, attrs[name]]));

/** Stable SVG fingerprint built from the same two-tone drawing the icon set paints for `name`. */
function svgHash(name) {
  assert.ok(ICONS.hasIcon(name), `icon ${name} is defined`);
  const svg = ICONS.createIcon(fakeDocument, name);
  const layers = svg.children.filter((child) => child.tag === "path").map((child) => pickAttrs(child.attributes));
  assert.ok(layers.length > 0, `icon ${name} draws at least one path`);
  return crypto.createHash("sha256").update(JSON.stringify({ viewBox: svg.attributes.viewBox, layers })).digest("hex");
}

const byId = (h, id) => h.document.getElementById(id);
const cell = (h, ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const fireKey = (h, target, k, extra = {}) => target.dispatchEvent({ type: "keydown", key: k, target, bubbles: true, ...extra });

async function openMod(mod) {
  const localStorage = createMemoryStorage();
  const h = await createWorkspaceHarness({ localStorage, search: `?module=${mod}` });
  h.localStorage = localStorage;
  await flushAsyncTurns(10);
  return h;
}

async function selectSheetRange(h, from, keys) {
  const start = cell(h, from);
  assert.ok(start, `${from} cell exists`);
  h.userClick(start);
  await flushAsyncTurns(2);
  start.focus();
  for (const [k, n] of keys) {
    for (let i = 0; i < n; i += 1) fireKey(h, h.document.activeElement, k, { shiftKey: true });
  }
  await flushAsyncTurns(4);
}

function duplicates(entries) {
  const byHash = new Map();
  for (const entry of entries) {
    const list = byHash.get(entry.hash) ?? [];
    list.push(entry);
    byHash.set(entry.hash, list);
  }
  return [...byHash.values()].filter((list) => list.length > 1);
}

async function collectQuickAnalysisItems(h) {
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  h.userClick(byId(h, "btn-sheet-quick-analysis"));
  const panel = byId(h, "sheet-quick-analysis-panel");
  assert.equal(panel.hidden, false, "quick analysis panel opens");
  const entries = [];
  for (const tab of QUICK_TABS) {
    h.userClick(byId(h, `sheet-quick-analysis-tab-${tab}`));
    await flushAsyncTurns(2);
    const items = [...panel.querySelectorAll(".eo-sheet-quick-analysis-item")];
    assert.equal(items.length, QUICK_COUNTS[tab], `${tab} tab item count`);
    for (const item of items) {
      const key = item.dataset.eoQuickAnalysisAction;
      const label = item.querySelector(".eo-sheet-quick-analysis-label")?.textContent.trim() ?? "";
      const iconHost = item.querySelector(".eo-sheet-quick-analysis-icon");
      const icon = iconHost?.dataset.icon ?? "";
      assert.ok(key, `${tab} item has an action key`);
      assert.ok(label, `${tab}/${key} has a label`);
      assert.ok(icon, `${tab}/${key} declares an icon`);
      assert.ok(iconHost.querySelector("svg"), `${tab}/${key} renders an SVG`);
      entries.push({ surface: "quick", tab, key, label, icon, hash: svgHash(icon) });
    }
  }
  return entries;
}

function collectMiniToolbar(h, id) {
  const toolbar = byId(h, id);
  assert.ok(toolbar, `${id} exists`);
  const buttons = [...toolbar.querySelectorAll("button[data-icon]")];
  return buttons.map((btn) => {
    const icon = btn.dataset.icon;
    const label = btn.getAttribute("aria-label") || btn.id;
    assert.ok(btn.querySelector("svg"), `${btn.id} renders an SVG`);
    return { surface: id, key: btn.id, label, icon, hash: svgHash(icon) };
  });
}

test("PD-1174 빠른 분석 34개 항목은 모두 서로 다른 아이콘 이름과 SVG 드로잉을 쓴다", async () => {
  const h = await openMod("SHEET");
  const items = await collectQuickAnalysisItems(h);
  assert.equal(items.length, 34, "five tabs hold 34 quick analysis items");

  const nameDupes = duplicates(items.map((item) => ({ ...item, hash: item.icon })));
  assert.deepEqual(nameDupes.map((group) => group[0].icon), [], "no icon name is reused across quick analysis items");
  const hashDupes = duplicates(items);
  assert.deepEqual(
    hashDupes.map((group) => group.map((item) => `${item.tab}/${item.key}:${item.icon}`)),
    [],
    "different quick analysis items never share one SVG drawing"
  );
  assert.equal(new Set(items.map((item) => item.hash)).size, items.length, "34 distinct SVG drawings");
});

test("PD-1174 차트 탭 5종 아이콘은 형태별로 따로 그린다", async () => {
  const h = await openMod("SHEET");
  const items = (await collectQuickAnalysisItems(h)).filter((item) => item.tab === "chart");
  const expected = {
    column: "quick-chart-column",
    bar: "quick-chart-bar",
    scatter: "quick-chart-scatter",
    line: "quick-chart-line",
    pie: "quick-chart-pie",
  };
  for (const key of CORE_CHARTS) {
    const item = items.find((entry) => entry.key === key);
    assert.ok(item, `chart item ${key} exists`);
    assert.equal(item.icon, expected[key], `${key} uses its own chart icon`);
  }
  assert.equal(new Set(CORE_CHARTS.map((key) => items.find((item) => item.key === key).hash)).size, 5, "five chart types have five distinct SVG drawings");
  assert.equal(new Set(items.map((item) => item.hash)).size, 11, "all 11 chart kinds stay distinct");
});

test("PD-1174 SHEET·SLIDE·DOC 미니 도구 모음은 버튼마다 다른 SVG를 쓰고 빠른 분석과 겹치지 않는다", async () => {
  const sheet = await openMod("SHEET");
  const quickItems = await collectQuickAnalysisItems(sheet);
  await selectSheetRange(sheet, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  assert.equal(byId(sheet, "sheet-mini-toolbar").hidden, false, "sheet mini toolbar is visible");
  const sheetMini = collectMiniToolbar(sheet, "sheet-mini-toolbar");
  assert.equal(sheetMini.length, 13, "sheet mini toolbar buttons");
  assert.deepEqual(duplicates(sheetMini).map((group) => group.map((item) => item.key)), [], "sheet mini toolbar has no duplicate SVG");

  const slide = await openMod("SLIDE");
  slide.host.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({
    kind: "textbox", x: 100, y: 100, w: 320, h: 120,
    text: "제목", font: "Pretendard", fontSizePt: 24, bold: false, italic: false, underline: false,
    align: "left", color: "2563EB",
  });
  await flushAsyncTurns(6);
  assert.equal(byId(slide, "slide-mini-toolbar").hidden, false, "slide mini toolbar is visible");
  const slideMini = collectMiniToolbar(slide, "slide-mini-toolbar");
  assert.equal(slideMini.length, 11, "slide mini toolbar buttons");
  assert.deepEqual(duplicates(slideMini).map((group) => group.map((item) => item.key)), [], "slide mini toolbar has no duplicate SVG");

  const doc = await openMod("DOC");
  const docMini = collectMiniToolbar(doc, "doc-mini-toolbar");
  assert.equal(docMini.length, 5, "doc mini toolbar buttons");
  assert.deepEqual(duplicates(docMini).map((group) => group.map((item) => item.key)), [], "doc mini toolbar has no duplicate SVG");

  const allMini = [...sheetMini, ...slideMini, ...docMini];
  const quickHashes = new Set(quickItems.map((item) => item.hash));
  const collisions = allMini.filter((item) => quickHashes.has(item.hash));
  assert.deepEqual(collisions.map((item) => `${item.key}:${item.icon}`), [], "quick analysis and mini toolbars never share an SVG");

  // Toolbars share only the identical text-formatting commands (bold, italic, underline, strike, font size,
  // text colour, alignment); every other toolbar button keeps its own drawing.
  const sameCommandIcons = ["bold", "italic", "underline", "strikethrough", "font-increase", "font-decrease", "text-color", "align-left", "align-center", "align-right"];
  const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const byHash = new Map();
  for (const item of allMini) {
    const list = byHash.get(item.hash) ?? [];
    list.push(item);
    byHash.set(item.hash, list);
  }
  const sharedIcons = [];
  for (const group of byHash.values()) {
    if (group.length < 2) continue;
    const icons = new Set(group.map((item) => item.icon));
    assert.equal(icons.size, 1, `shared toolbar SVG must be the same command icon: ${[...icons].join(" / ")}`);
    const icon = [...icons][0];
    assert.ok(sameCommandIcons.includes(icon), `${icon} is not a shared formatting command`);
    sharedIcons.push(icon);
  }
  assert.deepEqual(sharedIcons.sort(byName), [...sameCommandIcons].sort(byName), "toolbars share only the same formatting commands");
});
