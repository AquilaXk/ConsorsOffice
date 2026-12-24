import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

// PD-728: DOC key-input statistics are coalesced into one scheduled pass, block text counts are cached per block
// with WeakMap entries invalidated by DOM mutations, and dirty tab paragraphs share one batched layout pass.

const UI = (name) => path.join(path.dirname(fileURLToPath(import.meta.url)), "../crates/consorsoffice-app/ui", name);
const BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE", "PRE", "TD", "TH"]);

function fakeText(initial, onRead) {
  let value = initial;
  return {
    nodeType: 3,
    parentElement: null,
    get nodeValue() {
      onRead?.();
      return value;
    },
    set nodeValue(next) {
      value = String(next);
    },
  };
}

function fakeElement(tag, children = [], classes = []) {
  const classSet = new Set(classes);
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: "",
    dataset: {},
    childNodes: children,
    parentElement: null,
    classList: {
      contains: (name) => classSet.has(name),
      add: (name) => classSet.add(name),
      remove: (name) => classSet.delete(name),
    },
    matches(selector) {
      return BLOCK_TAGS.has(this.tagName) || classSet.has("eo-doc-note-body");
    },
  };
  for (const child of children) child.parentElement = el;
  return el;
}

function fakeBlockTree() {
  const reads = new Map();
  const track = (name, text) => fakeText(text, () => reads.set(name, (reads.get(name) || 0) + 1));
  const p1Text = track("p1", "가나 다");
  const noteRefText = track("noteRef", "1)");
  const noteRef = fakeElement("sup", [noteRefText], ["eo-note-ref"]);
  const p1 = fakeElement("p", [p1Text, noteRef]);
  const innerText = track("inner", "안쪽");
  const inner = fakeElement("p", [innerText]);
  const outer = fakeElement("td", [fakeText("바깥 "), inner]);
  const root = {
    nodeType: 1,
    dataset: {},
    childNodes: [p1, outer],
    _blocks: [p1, outer, inner],
    querySelectorAll() {
      return this._blocks;
    },
  };
  p1.parentElement = root;
  outer.parentElement = root;
  return { root, p1, p1Text, inner, innerText, reads };
}

class FakeMutationObserver {
  constructor(callback) {
    this.callback = callback;
    this.pending = [];
    this.observed = null;
    this.disconnected = false;
    FakeMutationObserver.instances.push(this);
  }
  observe(target, options) {
    this.observed = { target, options };
    this.disconnected = false;
  }
  disconnect() {
    this.disconnected = true;
  }
  takeRecords() {
    return this.pending.splice(0);
  }
  emit(record) {
    this.callback([record]);
  }
  static instances = [];
}

test("doc-word-count caches block text metrics in WeakMap entries and invalidates only changed blocks", () => {
  const { root, p1, p1Text, inner, innerText, reads } = fakeBlockTree();
  FakeMutationObserver.instances = [];
  const env = {};
  loadUiModule(UI("doc-word-count.js"), env);
  assert.equal(env.__CONSORSOFFICE_DOC_WORD_COUNT__.count(root, { lines: false }).words, 3, "the fallback without MutationObserver still counts nested blocks once");
  reads.clear();
  // Reload with the observer present: module constants and cache are per evaluation.
  const observedEnv = { MutationObserver: FakeMutationObserver };
  loadUiModule(UI("doc-word-count.js"), observedEnv);
  const api = observedEnv.__CONSORSOFFICE_DOC_WORD_COUNT__;
  const first = api.count(root, { lines: false });
  const observer = FakeMutationObserver.instances.at(-1);
  assert.equal(observer.observed.target, root, "the root is observed when count is first called");
  assert.deepEqual(first, { words: 3, charsWithSpaces: 6, charsWithoutSpaces: 5, paragraphs: 2, lines: 0 });
  assert.equal(reads.get("p1"), 1);
  assert.equal(reads.get("inner"), 1);
  assert.equal(reads.get("noteRef") ?? 0, 0, "the skipped inline element is not descended into");

  const beforeSecond = new Map(reads);
  const second = api.count(root, { lines: false });
  assert.deepEqual(second, first);
  assert.deepEqual(reads, beforeSecond, "an unchanged document reuses the cached block metrics");

  p1Text.nodeValue = "가나 다 라";
  observer.pending.push({ type: "characterData", target: p1Text });
  const third = api.count(root, { lines: false });
  assert.equal(third.words, 4);
  assert.equal(third.charsWithoutSpaces, 6);
  assert.equal(third.charsWithSpaces, 8);
  assert.equal(reads.get("p1"), 2, "the changed block is read again");
  assert.equal(reads.get("inner"), 1, "the unchanged block stays cached");
  assert.equal(reads.get("noteRef") ?? 0, 0);

  innerText.nodeValue = "안쪽 수정";
  observer.emit({ type: "characterData", target: innerText });
  const fourth = api.count(root, { lines: false });
  assert.equal(fourth.words, 5);
  assert.equal(fourth.paragraphs, 2);
  assert.equal(reads.get("p1"), 2, "the sibling block was not invalidated by the observer callback");
  assert.equal(reads.get("inner"), 2);

  const addedText = fakeText("새 문단");
  const added = fakeElement("p", [addedText]);
  added.parentElement = root;
  root.childNodes.push(added);
  root._blocks.push(added);
  observer.emit({ type: "childList", target: root, addedNodes: [added] });
  const fifth = api.count(root, { lines: false });
  assert.equal(fifth.paragraphs, 3);
  assert.equal(fifth.words, 7);
  assert.equal(reads.get("p1"), 2, "an added block leaves existing cached blocks intact");

  // lines=true still reads the text lines (or the fallback newline split) from the cached text.
  assert.equal(api.count(root).lines, 3);

  // A removed block is no longer part of the query result; its cache entry is simply unreachable.
  root._blocks = root._blocks.filter((block) => block !== p1);
  root.childNodes = root.childNodes.filter((block) => block !== p1);
  const sixth = api.count(root, { lines: false });
  assert.equal(sixth.paragraphs, 2);
  assert.equal(sixth.words, 4);
});

function tabParagraph(tag, text) {
  const spanText = fakeText("\t");
  const span = {
    nodeType: 1,
    tagName: "SPAN",
    parentNode: null,
    parentElement: null,
    dataset: {},
    style: { width: "" },
    textContent: "\t",
    classList: { contains: (name) => name === "eo-tab" },
    childNodes: [spanText],
    getBoundingClientRect: () => ({ left: 110, top: 10, width: 8, height: 16, right: 118, bottom: 26 }),
  };
  const before = fakeText(text);
  const p = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    dataset: { eoTabs: "1440:left:none" },
    childNodes: [before, span],
    normalize() {},
    closest: (selector) => (selector === "[data-eo-tabs]" ? p : null),
    querySelectorAll(selector) {
      return selector === ".eo-tab" ? [span] : [];
    },
    getBoundingClientRect() {
      this.rectReads += 1;
      return { left: 100, width: 600 };
    },
    rectReads: 0,
  };
  before.parentElement = p;
  before.parentNode = p;
  span.parentElement = p;
  span.parentNode = p;
  spanText.parentElement = span;
  spanText.parentNode = span;
  return p;
}

test("doc-word-tabs watch refreshes only the dirty tab paragraph and falls back to all on global mutations", async () => {
  const paragraphs = [tabParagraph("p", "가"), tabParagraph("p", "나")];
  const rafQueue = [];
  const listeners = new Map();
  const document = {
    readyState: "complete",
    getElementById: (id) => (id === "doc-editor" ? editor : null),
    createRange: () => ({
      startContainer: null,
      startOffset: 0,
      setStart() {},
      setStartAfter() {},
      setEndBefore() {},
      setEnd() {},
      getBoundingClientRect: () => ({ width: 20 }),
      toString: () => "가",
      intersectsNode: () => true,
    }),
  };
  const editor = {
    ownerDocument: document,
    dataset: { eoDefaults: "{}" },
    childNodes: paragraphs,
    querySelectorAll: (selector) => (selector === "[data-eo-tabs]" ? paragraphs.filter((p) => p.dataset.eoTabs !== undefined) : []),
    addEventListener: (type, fn) => listeners.set(type, fn),
  };
  for (const p of paragraphs) p.ownerDocument = document;
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      FakeObserver.instance = this;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  const env = {
    document,
    MutationObserver: FakeObserver,
    requestAnimationFrame: (fn) => rafQueue.push(fn),
    getComputedStyle: () => ({ paddingRight: "0", paddingLeft: "0", borderLeftWidth: "0" }),
    getSelection: () => null,
    __CONSORSOFFICE_DOC_WORD_BLOCKS__: { decodeTabs: () => [{ pos: 1440, align: "left", leader: "none" }] },
    __CONSORSOFFICE_DOC_WORD_COMMANDS__: { register() {}, run() {} },
  };
  loadUiModule(UI("doc-word-tabs.js"), env);
  const flushRaf = () => {
    while (rafQueue.length > 0) rafQueue.shift()();
  };
  assert.equal(rafQueue.length, 1, "the watcher schedules its initial pass");
  flushRaf();
  assert.deepEqual(paragraphs.map((p) => p.rectReads), [1, 1], "the initial pass lays out every tab paragraph");

  listeners.get("input")({ target: paragraphs[0] });
  assert.equal(rafQueue.length, 1);
  flushRaf();
  assert.deepEqual(paragraphs.map((p) => p.rectReads), [2, 1], "typing in one paragraph reads only that paragraph");

  FakeObserver.instance.callback([{ type: "attributes", attributeName: "data-eo-tabs", target: paragraphs[1] }]);
  flushRaf();
  assert.deepEqual(paragraphs.map((p) => p.rectReads), [2, 2], "a tab-stop attribute change reads only its paragraph");

  FakeObserver.instance.callback([{ type: "childList", target: editor, addedNodes: [fakeText("본문")] }]);
  flushRaf();
  assert.deepEqual(paragraphs.map((p) => p.rectReads), [3, 3], "an unscoped mutation falls back to all tab paragraphs");
});

async function tabsHarness() {
  const h = await createRunHarness([p("가\t나\t다"), p("라\t마\t바"), p("사\t아\t자")]);
  const { document, host, editor } = h;
  const paragraphs = Array.from(editor.children);
  const tabs = host.__CONSORSOFFICE_DOC_WORD_TABS__;
  let layoutDirty = false;
  let reflows = 0;
  let styleWrites = 0;
  for (const para of paragraphs) {
    para.dataset.eoTabs = "7200:right:dot;1440:left:none";
    tabs.wrapTabs(document, para);
    for (const span of Array.from(para.querySelectorAll(".eo-tab"))) {
      const inner = span.style;
      span.style = new Proxy(inner, {
        set(target, prop, value) {
          if (prop === "width") {
            styleWrites += 1;
            layoutDirty = true;
          }
          target[prop] = value;
          return true;
        },
      });
      span.getBoundingClientRect = () => {
        if (layoutDirty) {
          reflows += 1;
          layoutDirty = false;
        }
        return { left: 110, top: 10, width: 8, height: 16, right: 118, bottom: 26 };
      };
    }
    para.getBoundingClientRect = () => {
      if (layoutDirty) {
        reflows += 1;
        layoutDirty = false;
      }
      return { left: 100, top: 10, width: 600, height: 20, right: 700, bottom: 30 };
    };
  }
  host.getComputedStyle = () => {
    if (layoutDirty) {
      reflows += 1;
      layoutDirty = false;
    }
    return { paddingRight: "0", paddingLeft: "0", borderLeftWidth: "0" };
  };
  document.createRange = () => ({
    startContainer: null,
    startOffset: 0,
    setStart() {},
    setStartAfter() {},
    setEndBefore() {},
    setEnd() {},
    getBoundingClientRect: () => ({ width: 20 }),
    toString: () => "12.5",
    intersectsNode: () => true,
  });
  const snapshot = () =>
    paragraphs.map((para) =>
      Array.from(para.querySelectorAll(".eo-tab")).map((span) => [span.style.width, span.dataset.eoLeader])
    );
  return {
    tabs,
    editor,
    paragraphs,
    snapshot,
    layout: () => {
      layoutDirty = false;
      reflows = 0;
      styleWrites = 0;
    },
    read: () => ({ reflows, styleWrites }),
  };
}

test("doc-word-tabs lays out several dirty tab paragraphs in one batched reflow with the same widths", async () => {
  const t = await tabsHarness();
  t.layout();
  t.tabs.refresh(t.editor, t.paragraphs);
  const batched = t.read();
  const batchedSnapshot = t.snapshot();
  assert.equal(batched.reflows, 1, "all dirty tab paragraphs share one forced layout pass");
  assert.ok(batched.styleWrites > 0);
  assert.ok(batchedSnapshot.flat().every(([width]) => /^\d+\.\dpx$/.test(width)), JSON.stringify(batchedSnapshot));

  t.layout();
  for (const para of t.paragraphs) t.tabs.refresh(t.editor, [para]);
  const separate = t.read();
  assert.equal(separate.reflows, t.paragraphs.length, "one paragraph at a time still forces one layout per paragraph");
  assert.deepEqual(t.snapshot(), batchedSnapshot, "the batched pass writes the same widths and leaders");
});

test("doc-ime key input bursts schedule one statistics pass and update the same status output", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-doc-perf-p015" });
  await flushAsyncTurns(10);
  const { document, host } = h;
  const editor = document.getElementById("doc-editor");
  editor.innerHTML = "<p>하나 둘 셋</p>";
  host.__CONSORSOFFICE_DIALOG_LAZY__.hydrateDialog(document.getElementById("smart-dialog"), document);
  const wordCount = host.__CONSORSOFFICE_DOC_WORD_COUNT__;
  const original = wordCount.count;
  let calls = 0;
  wordCount.count = (...args) => {
    calls += 1;
    return original(...args);
  };
  const para = editor.querySelector("p");
  for (let i = 0; i < 20; i += 1) {
    para.firstChild.data = "하나 둘 셋" + "x".repeat(i);
    editor.dispatchEvent({ type: "input", target: para });
  }
  assert.equal(calls, 0, "no whole-document count runs synchronously on key input");
  await flushAsyncTurns(10);
  assert.ok(calls >= 1 && calls <= 2, `one scheduled pass and its deferred status path ran (${calls} calls)`);
  const expected = original(editor, { lines: false });
  assert.equal(document.getElementById("status-word-count").textContent, expected.words + "개 단어");
  assert.equal(document.getElementById("status-char-count").textContent, expected.charsWithoutSpaces + "자");
  assert.equal(document.getElementById("smart-stats").textContent, "문자: 25 · 단어: 3 · 읽기 시간: 1초");

  calls = 0;
  for (let i = 0; i < 10; i += 1) {
    para.firstChild.data = "하나 둘 셋" + "y".repeat(i);
    editor.dispatchEvent({ type: "input", target: para });
  }
  assert.equal(calls, 0);
  await flushAsyncTurns(10);
  assert.ok(calls >= 1 && calls <= 2, `the next burst is coalesced again (${calls} calls)`);
  assert.equal(document.getElementById("smart-stats").textContent, "문자: 15 · 단어: 3 · 읽기 시간: 1초");
});
