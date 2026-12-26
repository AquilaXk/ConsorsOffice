import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

// PD-739: hot paths of DOC, SLIDE and Copilot — frame repaint cache, ribbon scheduling/target cache,
// page unit Map index, navigation search debounce, snap guide patching, guide drag repaint and baseline lint cache.

const UI = (name) => path.join(path.dirname(fileURLToPath(import.meta.url)), "../crates/consorsoffice-app/ui", name);

async function openModule(module, win) {
  const h = await createWorkspaceHarness({ search: `?module=${module}&win=${win}` });
  await flushAsyncTurns(8);
  if (module !== "DOC") {
    switchModule(h.document, module);
    await flushAsyncTurns(8);
  }
  return h;
}

function fakePages(heights) {
  const raf = [];
  const observers = [];
  const make = (tag, h) => {
    const style = new Map();
    const el = {
      nodeType: 1, tagName: tag, h, hidden: false, className: "", dataset: {},
      style: { setProperty: (k, v) => style.set(k, v), removeProperty: (k) => style.delete(k), get: (k) => style.get(k), has: (k) => style.has(k) },
      classList: { contains: (c) => el.className.split(" ").includes(c) },
      getAttribute: (k) => (k === "style" ? [...style].map(([a, b]) => a + ":" + b).join(";") : el._attrs?.[k] ?? null),
      setAttribute(k, v) { el._attrs = { ...(el._attrs || {}), [k]: v }; },
      removeAttribute(k) { const a = { ...(el._attrs || {}) }; delete a[k]; el._attrs = a; },
      get parentElement() { return editor; },
      children: [],
      contains: (n) => n === el || el.children.includes(n),
      getBoundingClientRect: () => rectOf(el),
    };
    return el;
  };
  const rectOf = (el) => {
    let bottom = 38;
    for (const child of editor.children) {
      if (child.tagName === "FOOTER" || child.hidden) continue;
      const pushed = child.getAttribute("data-eo-pg")?.includes("m") && child.style.has("--pg-mt");
      const top = bottom + (pushed ? Number.parseFloat(child.style.get("--pg-mt")) : 10);
      bottom = top + child.h;
      if (child === el) return { top, bottom, height: child.h, width: 794 };
    }
    return { top: 0, bottom: 0, height: 0, width: 794 };
  };
  const editor = {
    nodeType: 1, tagName: "ARTICLE", isConnected: true, offsetWidth: 794, dataset: {}, children: [], className: "",
    style: { setProperty() {}, removeProperty() {}, maxWidth: "" },
    classList: { contains: (c) => editor.className.split(" ").includes(c), toggle(c, on) { const set = new Set(editor.className.split(" ").filter(Boolean)); if (on) set.add(c); else set.delete(c); editor.className = [...set].join(" "); } },
    getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0, width: 794 }),
    getClientRects: () => [{}],
    addEventListener() {}, removeEventListener() {},
    contains: (n) => editor.children.includes(n) || n === editor,
    querySelector: (sel) => editor.children.find((c) => c.tagName === "FOOTER") ?? null,
    appendChild(c) { editor.children.push(c); c.children = c.children ?? []; return c; },
  };
  heights.forEach((h) => editor.children.push(make("P", h)));
  const documentStub = {
    createElement: (tag) => Object.assign(make(tag.toUpperCase(), 0), { children: [], lastChild: null, setAttribute() {}, remove() {}, appendChild(c) { this.children.push(c); this.lastChild = c; } }),
    addEventListener() {},
  };
  const env = {
    requestAnimationFrame: (fn) => raf.push(fn),
    getComputedStyle: () => ({ fontSize: "16px", lineHeight: "26.4px", display: "block", paddingTop: "48px", paddingBottom: "48px", paddingLeft: "56px", paddingRight: "56px" }),
    MutationObserver: class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} takeRecords() { return []; } },
    CSS: { supports: () => false },
    getSelection: () => null,
  };
  loadUiModule(UI("doc-pages-core.js"), env);
  loadUiModule(UI("doc-pages.js"), env);
  return { editor, env, observers, document: documentStub, flush: () => raf.splice(0).forEach((fn) => fn()) };
}

test("PD-739: doc-pages uses a Map unit index for dirty block measurements and keeps the same pages", () => {
  const page = fakePages(Array.from({ length: 200 }, () => 100));
  const pages = page.env.__CONSORSOFFICE_CREATE_DOC_PAGES__({ document: page.document, env: page.env });
  pages.attach(page.editor);
  pages.layoutNow();
  const before = pages.blockPages().map((b) => b.page);
  assert.ok(pages.pageCount() > 1);
  const orig = Array.prototype.indexOf;
  let calls = 0;
  Array.prototype.indexOf = function (...args) {
    calls += 1;
    return orig.apply(this, args);
  };
  try {
    page.observers[0].cb(Array.from({ length: 50 }, (_, i) => ({ type: "characterData", target: page.editor.children[i * 3] })));
    page.flush();
  } finally {
    Array.prototype.indexOf = orig;
  }
  assert.equal(calls, 0, "dirty block lookups use the cached Map index instead of Array#indexOf");
  assert.deepEqual(pages.blockPages().map((b) => b.page), before);
});

test("PD-739: doc-page-frame reuses section content keys until a frame mutation arrives", async () => {
  const h = await openModule("DOC", "hot-frame");
  const { document, host } = h;
  const editor = document.getElementById("doc-editor");
  editor.innerHTML = "<p>본문</p>";
  const header = document.createElement("section");
  header.className = "eo-page-frame";
  header.dataset.eoHf = "header";
  const hp = document.createElement("p");
  hp.textContent = "머리글 원래 글";
  header.appendChild(hp);
  editor.insertBefore(header, editor.firstChild);
  const layer = document.createElement("footer");
  layer.className = "doc-page-layer";
  const sheet = document.createElement("i");
  sheet.className = "doc-page-sheet";
  layer.appendChild(sheet);
  editor.appendChild(layer);
  const instances = [];
  class FakeObserver {
    constructor(cb) { this.cb = cb; instances.push(this); }
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
    emit(records) { this.cb(records); }
  }
  const env = { MutationObserver: FakeObserver, requestAnimationFrame: (fn) => fn() };
  const frame = host.__CONSORSOFFICE_CREATE_DOC_PAGE_FRAME__({
    document, env, getActiveModule: () => "DOC", getFileName: () => "hot.docx", withUndo: (fn) => fn(), setFeedback: () => {},
  });
  frame.attach(editor, { onSheets: () => () => {} });
  let reads = 0;
  const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(header), "innerHTML");
  Object.defineProperty(header, "innerHTML", {
    configurable: true,
    get() { reads += 1; return desc.get.call(this); },
    set(v) { desc.set.call(this, v); },
  });
  frame.paint();
  const firstCopy = layer.querySelector('.doc-page-hf[data-hf="header"]').textContent;
  reads = 0;
  for (let i = 0; i < 25; i += 1) frame.paint();
  assert.equal(reads, 0, "unchanged header/footer content is not serialized again");
  assert.equal(layer.querySelector('.doc-page-hf[data-hf="header"]').textContent, firstCopy);
  hp.textContent = "머리글 바뀐 글";
  instances.at(-1).emit([{ type: "characterData", target: hp }]);
  frame.paint();
  assert.equal(reads, 1, "a mutation inside the frame marks its content key dirty");
  assert.equal(layer.querySelector('.doc-page-hf[data-hf="header"]').textContent, "머리글 바뀐 글");

  // Without a MutationObserver the unchanged path keeps reading the live DOM (fallback stays correct).
  const plain = host.__CONSORSOFFICE_CREATE_DOC_PAGE_FRAME__({
    document, env: { requestAnimationFrame: (fn) => fn() }, getActiveModule: () => "DOC", getFileName: () => "hot.docx", withUndo: (fn) => fn(), setFeedback: () => {},
  });
  plain.attach(editor, { onSheets: () => () => {} });
  hp.textContent = "머리글 두번째 글";
  plain.paint();
  assert.equal(layer.querySelector('.doc-page-hf[data-hf="header"]').textContent, "머리글 두번째 글");
});

test("PD-739: doc-nav-pane search input coalesces rapid typing into leading and trailing runs", async () => {
  const h = await openModule("DOC", "hot-nav");
  const { document, host } = h;
  const editor = document.getElementById("doc-editor");
  editor.innerHTML = Array.from({ length: 40 }, (_, i) => `<p>문단 ${i} 사과 바나나 바나나잼</p>`).join("");
  host.__CONSORSOFFICE_DOC_PAGES__?.layoutNow?.();
  document.getElementById("doc-nav-tab-results").click();
  const input = document.getElementById("doc-nav-search-input");
  const listEl = document.getElementById("doc-nav-search-list");
  const countEl = document.getElementById("doc-nav-search-count");
  let renders = 0;
  const origReplace = listEl.replaceChildren.bind(listEl);
  listEl.replaceChildren = (...args) => { renders += 1; return origReplace(...args); };
  const type = (value) => {
    input.value = value;
    input.dispatchEvent({ type: "input", target: input });
  };
  type("사과");
  assert.equal(countEl.textContent, "40개 결과", "the leading edge renders immediately");
  type("사과 바");
  type("사과 바나");
  type("사과 바나나");
  assert.equal(renders, 1, "events inside the debounce window do not render again");
  assert.equal(countEl.textContent, "40개 결과");
  h.advanceTimers(200);
  assert.equal(renders, 2, "the trailing edge renders the last query once");
  assert.equal(listEl.querySelectorAll(".outline-item").length, 40);
  assert.equal(countEl.textContent, "40개 결과");
  // Clearing while a window is open clears immediately.
  type("사과");
  type("");
  assert.equal(countEl.textContent, "");
  assert.equal(listEl.querySelectorAll(".outline-item").length, 0);
});

test("PD-739: ribbon-chrome target cache invalidates on removal/hidden and doc-ribbon-identical caches needsState within a tick", async () => {
  const h = await openModule("DOC", "hot-ribbon");
  const { document, host } = h;
  const chrome = host.__CONSORSOFFICE_RIBBON_CHROME__;
  const identical = host.__CONSORSOFFICE_DOC_IDENTICAL__;
  chrome.selectTab("DOC", "insert");
  const firstStates = [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((b) => `${b.disabled}:${b.getAttribute("aria-pressed") || ""}`);
  for (let i = 0; i < 20; i += 1) chrome.selectTab("DOC", "insert");
  const cachedStates = [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((b) => `${b.disabled}:${b.getAttribute("aria-pressed") || ""}`);
  assert.deepEqual(cachedStates, firstStates);
  const target = document.querySelector('.md-item[data-studio-menu-cmd="doc-mod-page-break"]');
  assert.ok(target);
  target.remove();
  chrome.selectTab("DOC", "insert");
  const afterRemove = [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((b) => `${b.disabled}:${b.getAttribute("aria-pressed") || ""}`);
  assert.deepEqual(afterRemove, firstStates, "a removed target is looked up again without breaking the tab");

  await flushAsyncTurns(1);
  const editor = document.getElementById("doc-editor");
  editor.innerHTML = "<p>상태 캐시 본문</p>";
  let queries = 0;
  const origQuery = editor.querySelector.bind(editor);
  editor.querySelector = (...args) => { queries += 1; return origQuery(...args); };
  identical.sync("DOC", "review");
  const afterFirst = queries;
  assert.ok(afterFirst > 0);
  identical.sync("DOC", "review");
  assert.equal(queries, afterFirst, "a second sync in the same tick reuses needsState");
  editor.querySelector = origQuery;
  editor.dispatchEvent({ type: "input", target: editor });
  await flushAsyncTurns(4);
});

test("PD-739: slide canvas patches snap guide nodes in place and avoids a duplicate deck structuredClone", async () => {
  const h = await openModule("SLIDE", "hot-snap");
  const { document, host } = h;
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  h.userClick(document.querySelector('#menu-bar [data-slide-act="insert-textbox"]'));
  await flushAsyncTurns(4);
  const layer = document.getElementById("slide-canvas-layer");
  const snapLayer = document.getElementById("slide-snap-layer");
  let clears = 0;
  const origClear = snapLayer.replaceChildren.bind(snapLayer);
  snapLayer.replaceChildren = (...args) => { clears += 1; return origClear(...args); };
  const stage = document.getElementById("slide-stage-box");
  const origRect = stage.getBoundingClientRect;
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 });
  const card = layer.querySelector(".slide-el");
  const origClone = globalThis.structuredClone;
  let deckClones = 0;
  globalThis.structuredClone = (value, ...rest) => {
    if (Array.isArray(value) && value[0] && Array.isArray(value[0].elements)) deckClones += 1;
    return origClone(value, ...rest);
  };
  try {
    card.dispatchEvent({ type: "mousedown", button: 0, clientX: 640, clientY: 360, target: card, preventDefault() {}, stopPropagation() {} });
    document.dispatchEvent({ type: "mousemove", clientX: 680, clientY: 400 });
    const vLine = snapLayer.querySelector(".slide-snap-line-v");
    const hLine = snapLayer.querySelector(".slide-snap-line-h");
    assert.ok(vLine || hLine, "a snap guide line is drawn while aligned");
    clears = 0;
    document.dispatchEvent({ type: "mousemove", clientX: 680, clientY: 400 });
    document.dispatchEvent({ type: "mousemove", clientX: 680, clientY: 400 });
    assert.equal(clears, 0, "moving keeps the snap guide layer children in place");
    if (vLine) assert.equal(snapLayer.querySelector(".slide-snap-line-v"), vLine, "the vertical guide node is reused");
    if (hLine) assert.equal(snapLayer.querySelector(".slide-snap-line-h"), hLine, "the horizontal guide node is reused");
    document.dispatchEvent({ type: "mouseup", clientX: 680, clientY: 400 });
    assert.equal(snapLayer.hidden, true);
    assert.equal(deckClones, 1, "captureWorkspaceSnapshot clones the slide deck once for a drag");
  } finally {
    globalThis.structuredClone = origClone;
    stage.getBoundingClientRect = origRect;
  }
  assert.ok(canvas.getElements().length === 1);
});

test("PD-739: slide-guides patches the dragged line during moves and repaints the layer on mouseup", async () => {
  const h = await openModule("SLIDE", "hot-guides");
  const { document, host } = h;
  host.__CONSORSOFFICE_SLIDE_RUN_ACT__("view-guides");
  const layer = document.getElementById("slide-guide-layer");
  let clears = 0;
  const origClear = layer.replaceChildren.bind(layer);
  layer.replaceChildren = (...args) => { clears += 1; return origClear(...args); };
  const line = layer.querySelector(".slide-guide");
  const stage = document.getElementById("slide-stage-box");
  const origRect = stage.getBoundingClientRect;
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 });
  try {
    clears = 0;
    line.dispatchEvent({ type: "mousedown", button: 0, clientX: 320, clientY: 180, target: line, preventDefault() {}, stopPropagation() {} });
    document.dispatchEvent({ type: "mousemove", clientX: 320, clientY: 180 });
    const deck = host.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide();
    assert.equal(deck.guides[0].posPt, 480, "the guide state follows the pointer during the drag");
    for (let i = 1; i < 40; i += 1) document.dispatchEvent({ type: "mousemove", clientX: 320 + i, clientY: 180 });
    assert.equal(clears, 0, "guide moves patch the line without repainting rulers and the layer");
    assert.ok(deck.guides[0].posPt > 480, "the guide state keeps moving with the pointer");
    document.dispatchEvent({ type: "mouseup", clientX: 360, clientY: 180 });
    assert.equal(clears, 1, "mouseup repaints the guide layer once");
    assert.ok(deck.guides[0].posPt > 480, "the final guide position is committed on mouseup");
    assert.ok(layer.querySelector(".slide-guide").style.left.endsWith("%"));
  } finally {
    stage.getBoundingClientRect = origRect;
  }
});

test("PD-739: copilot baseline lint cache skips the unchanged live lint and recomputes when the document changes", async () => {
  const h = await openModule("DOC", "hot-copilot");
  const { document, host } = h;
  const editor = document.getElementById("doc-editor");
  editor.innerHTML = "<p>문단 하나</p><p>문단 둘</p>";
  await flushAsyncTurns(4);
  const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
  let ipcCalls = 0;
  const invokeIpc = async (_command, payload) => {
    ipcCalls += 1;
    const hasMarker = String(payload).includes("오류문");
    return { layoutLint: { issues: hasMarker ? [{ kind: "test", targetId: "t", message: "기존 오류문 항목" }] : [] } };
  };
  const ctx = { document, docBlocksOf: docHtml.docBlocksOf, buildDocBlockElement: docHtml.buildDocBlockElement, invokeIpc, getHwpSnapshot: () => null };
  const op = { op: "doc.replace_paragraphs", replacements: [{ index: 1, text: "고친 문단" }] };
  const first = await host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__("DOC", [op], ctx);
  assert.equal(first.ok, true);
  assert.equal(ipcCalls, 2, "first proposal runs baseline and after lint");
  for (let i = 0; i < 3; i += 1) {
    const again = await host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__("DOC", [op], ctx);
    assert.deepEqual(again, first);
  }
  assert.equal(ipcCalls, 5, "unchanged live document reuses the baseline lint (3 after runs + 1 cached baseline)");
  editor.innerHTML = "<p>문단 하나</p><p>오류문 포함</p>";
  const changed = await host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__("DOC", [op], ctx);
  assert.equal(changed.ok, true, "a changed live document recomputes its baseline instead of reusing stale issues");
  assert.equal(ipcCalls, 7, "changed live document runs baseline and after lint again");

  const deck = Array.from({ length: 4 }, (_, i) => ({ layout: "titleContent", title: `슬라이드 ${i}`, elements: [{ id: "el-1", kind: "textbox", x: 10, y: 10, w: 100, h: 40, text: "글", fontSizePt: 16 }] }));
  let slideIpc = 0;
  const slideInvoke = async () => { slideIpc += 1; return { layoutLint: { issues: [] } }; };
  const slideCtx = { document, slideDeckState: deck, invokeIpc: slideInvoke, executeSlideOperation: () => {}, getActiveSlideIndex: () => 0 };
  const slideOp = { op: "slide.add_element", slide: 0, element: { kind: "textbox", x: 1, y: 2, w: 30, h: 20, text: "새 글" } };
  const slideFirst = await host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__("SLIDE", [slideOp], slideCtx);
  assert.equal(slideFirst.ok, true);
  assert.equal(slideIpc, 2);
  await host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__("SLIDE", [slideOp], slideCtx);
  assert.equal(slideIpc, 3, "repeated slide proposal reuses the slide baseline lint");
  deck[0].title = "바뀐 슬라이드";
  await host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__("SLIDE", [slideOp], slideCtx);
  assert.equal(slideIpc, 5, "changed slide deck recomputes baseline and after lint");
});
