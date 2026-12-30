import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

// PD-1152: HWP `[창 목록]` dialog 1:1 from real captures — 이름/경로 listbox with multi-select,
// selected-window batch save and 가로로/세로로 배열 icon buttons, 창 전환(W) (exactly one selected),
// 닫기 and ? help. Paths are display-only (PD-088 amendment); batch save round-trips only opaque
// window ids and a single-use token, never a path.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createFakeDocument() {
  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.detail = init.detail;
      this.target = null;
      this.defaultPrevented = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.stopped = true; }
  }

  class FakeElement {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = doc;
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.textContent = "";
      this.className = "";
      this.title = "";
      this.disabled = false;
      this.inert = false;
      this._tabIndex = -1;
      this.offsetParent = {};
    }
    get id() { return this.attributes.get("id") || ""; }
    set id(value) { this.setAttribute("id", value); }
    get tabIndex() { return this._tabIndex; }
    set tabIndex(value) {
      this._tabIndex = Number(value);
      this.setAttribute("tabindex", String(this._tabIndex));
    }
    get classList() {
      const el = this;
      const set = () => new Set(String(el.className).split(/\s+/).filter(Boolean));
      return {
        contains: (name) => set().has(name),
        add: (name) => { const s = set(); s.add(name); el.className = [...s].join(" "); },
        remove: (name) => { const s = set(); s.delete(name); el.className = [...s].join(" "); },
      };
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
      if (name === "tabindex") this._tabIndex = Number(value);
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    removeAttribute(name) { this.attributes.delete(name); }
    appendChild(child) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) { for (const node of nodes) this.appendChild(node); }
    remove() {
      if (!this.parentNode) return;
      const index = this.parentNode.children.indexOf(this);
      if (index >= 0) this.parentNode.children.splice(index, 1);
      this.parentNode = null;
    }
    get firstChild() { return this.children[0] || null; }
    contains(node) {
      if (node === this) return true;
      return this.children.some((child) => child.contains(node));
    }
    closest() { return null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    }
    dispatchEvent(event) {
      if (!event.target) event.target = this;
      for (let node = this; node; node = event.bubbles ? node.parentNode : null) {
        for (const fn of [...(node.listeners?.get(event.type) || [])]) fn(event);
        if (event.stopped) break;
      }
      return !event.defaultPrevented;
    }
    focus() { doc.activeElement = this; }
    click() { return this.dispatchEvent(new FakeCustomEvent("click")); }
    querySelectorAll(selector) {
      const parts = selector.split(",").map((part) => part.trim());
      const matches = (el) => parts.some((part) => {
        if (part === "button") return el.tagName === "BUTTON";
        const attr = /^\[([a-z-]+)='([^']*)'\]$/.exec(part);
        if (attr) return el.getAttribute(attr[1]) === attr[2];
        if (part.startsWith(".")) return el.classList.contains(part.slice(1));
        return false;
      });
      const out = [];
      const walk = (el) => {
        for (const child of el.children) {
          if (matches(child)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  const doc = {
    activeElement: null,
    listeners: new Map(),
    createElement: (tag) => new FakeElement(tag),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    },
    dispatchKey(event) {
      const ev = new FakeCustomEvent("keydown");
      Object.assign(ev, event);
      for (const fn of [...(this.listeners.get("keydown") || [])]) fn(ev);
      return ev;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  doc.defaultView = { CustomEvent: FakeCustomEvent };
  doc.body = new FakeElement("body");
  return doc;
}

function allElements(root) {
  const out = [];
  const walk = (el) => {
    out.push(el);
    for (const child of el.children) walk(child);
  };
  walk(root);
  return out;
}

function byClass(root, cls) {
  return allElements(root).filter((el) => el.classList.contains(cls));
}

function byAction(dialog, action) {
  return allElements(dialog).find((el) => el.dataset.windowAction === action);
}

function dialogOf(doc) {
  const overlay = doc.body.children.find((el) => el.classList.contains("modal-overlay"));
  if (!overlay) return null;
  return overlay.children.find((el) => el.id === "hwp-window-list-dialog");
}

function openDialog(doc, bridge, rows, options = {}) {
  const applied = [];
  const host = {
    document: doc,
    __CONSORSOFFICE_ICONS__: {
      applyIcons: (targetDoc, target) => applied.push({ targetDoc, target }),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  loadUiModule(path.join(UI_DIR, "window-list-dialog.js"), host);
  const promise = host.__CONSORSOFFICE_WINDOW_LIST_DIALOG__.open(doc, rows, options);
  return { promise, applied, host };
}

test("PD-1152 HWP 창 목록 dialog renders 이름/경로 rows, multi-selects, batch saves, arranges and switches", async () => {
  const doc = createFakeDocument();
  const calls = {
    save: [],
    arrange: [],
    focus: [],
    feedback: [],
    help: [],
  };
  let refreshed = [
    { id: "w1", title: "공문.hwpx:1", active: false, path: "C:\\문서\\공문.hwpx" },
    { id: "w2", title: "공문.hwpx:2", active: true, path: "C:\\문서\\공문.hwpx" },
    { id: "w3", title: "제목 없음", active: false, path: "" },
  ];
  const { promise, applied } = openDialog(
    doc,
    null,
    [
      { id: "w1", title: "  공문.hwpx:1  ", active: false, path: "C:\\문서\\공문.hwpx" },
      { id: "w2", title: "공문.hwpx:2", active: true, path: "C:\\문서\\공문.hwpx" },
      { id: "../evil", title: "탈출", active: false, path: "C:\\evil" },
      { id: "w3", title: "   ", active: false, path: 42 },
    ],
    {
      onSave: async (ids) => {
        calls.save.push(ids);
        refreshed = refreshed.map((row) => (ids.includes(row.id) ? { ...row, title: "저장됨.hwpx" } : row));
        return refreshed;
      },
      onArrange: async (mode, ids) => { calls.arrange.push({ mode, ids }); },
      onFocus: async (id) => { calls.focus.push(id); return true; },
      onHelp: (open) => calls.help.push(open),
      onFeedback: (message) => calls.feedback.push(message),
    },
  );

  const dialog = dialogOf(doc);
  assert.ok(dialog, "창 목록 대화상자가 열린다");
  assert.equal(dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(dialog.getAttribute("aria-label"), "창 목록");
  assert.equal(applied.length, 1, "아이콘 세트가 대화상자에 적용된다");
  assert.equal(applied[0].target, dialog);

  const text = allElements(dialog).map((el) => el.textContent).filter(Boolean);
  assert.ok(text.includes("창 목록"));
  assert.ok(text.includes("이름"));
  assert.ok(text.includes("경로"));

  const list = allElements(dialog).find((el) => el.getAttribute("role") === "listbox");
  assert.equal(list.getAttribute("aria-multiselectable"), "true");
  const rows = allElements(list).filter((el) => el.getAttribute("role") === "option");
  assert.equal(rows.length, 3, "식별자가 잘못된 행은 Fail-Closed로 버린다");
  assert.deepEqual(rows.map((row) => row.dataset.windowId), ["w1", "w2", "w3"]);
  assert.equal(rows[0].children[0].textContent, "공문.hwpx:1", "제목 앞뒤 공백을 정리한다");
  assert.equal(rows[0].children[1].textContent, "C:\\문서\\공문.hwpx", "경로는 표시 전용 열이다");
  assert.equal(rows[2].children[0].textContent, "제목 없음");
  assert.equal(rows[2].children[1].textContent, "");
  assert.equal(rows[0].getAttribute("aria-selected"), "false");
  assert.equal(rows[1].getAttribute("aria-selected"), "true", "활성 창 행이 처음 선택된다");
  assert.equal(rows[1].getAttribute("data-active"), "true");
  assert.equal(rows[0].getAttribute("data-active"), "false");

  const saveBtn = byAction(dialog, "save");
  const horizontalBtn = byAction(dialog, "arrange-horizontal");
  const verticalBtn = byAction(dialog, "arrange-vertical");
  const switchBtn = byAction(dialog, "switch");
  const closeBtn = byAction(dialog, "close");
  assert.equal(saveBtn.disabled, false);
  assert.equal(horizontalBtn.disabled, false);
  assert.equal(verticalBtn.disabled, false);
  assert.equal(switchBtn.disabled, false, "행이 하나만 선택되면 창 전환이 활성화된다");
  assert.equal(closeBtn.disabled, false);
  assert.equal(saveBtn.dataset.windowAction, "save");
  assert.equal(byClass(dialog, "hwp-window-tool-icon").length, 3);
  assert.deepEqual(
    byClass(dialog, "hwp-window-tool-icon").map((el) => el.dataset.icon),
    ["window-list-save", "window-list-arrange-horizontal", "window-list-arrange-vertical"],
  );

  // Ctrl-click adds a second row and disables 창 전환(W).
  rows[0].dispatchEvent(Object.assign(new doc.defaultView.CustomEvent("click"), { ctrlKey: true }));
  assert.equal(rows[0].getAttribute("aria-selected"), "true");
  assert.equal(rows[1].getAttribute("aria-selected"), "true");
  assert.equal(switchBtn.disabled, true, "두 개 이상 선택되면 창 전환이 비활성화된다");
  assert.equal(saveBtn.disabled, false, "여러 창 일괄 저장은 활성화된다");

  // Save reports selected opaque ids, keeps the dialog open and refreshes the rows.
  saveBtn.click();
  await flush();
  assert.deepEqual(calls.save, [["w1", "w2"]], "선택한 행의 불투명 창 식별자만 넘긴다");
  assert.deepEqual(calls.feedback, [], "저장 성공 피드백은 doc-window-actions가 맡고 대화상자는 재오류만 알린다");
  let liveRows = allElements(list).filter((el) => el.getAttribute("role") === "option");
  assert.equal(liveRows[0].children[0].textContent, "저장됨.hwpx");
  assert.equal(liveRows[0].getAttribute("aria-selected"), "true", "저장 후에도 선택이 유지된다");
  assert.equal(liveRows[1].getAttribute("aria-selected"), "true");
  assert.equal(dialogOf(doc), dialog, "저장 후 대화상자는 그대로 남는다");

  // A normal click selects a single row; arrange actions receive selected ids.
  liveRows[0].click();
  assert.equal(liveRows[0].getAttribute("aria-selected"), "true");
  assert.equal(liveRows[1].getAttribute("aria-selected"), "false");
  assert.equal(switchBtn.disabled, false);
  horizontalBtn.click();
  await flush();
  verticalBtn.click();
  await flush();
  assert.deepEqual(calls.arrange, [
    { mode: "horizontal", ids: ["w1"] },
    { mode: "vertical", ids: ["w1"] },
  ]);

  // Shift-click selects a range.
  liveRows[2].dispatchEvent(Object.assign(new doc.defaultView.CustomEvent("click"), { shiftKey: true }));
  assert.equal(liveRows[0].getAttribute("aria-selected"), "true");
  assert.equal(liveRows[1].getAttribute("aria-selected"), "true");
  assert.equal(liveRows[2].getAttribute("aria-selected"), "true");
  assert.equal(switchBtn.disabled, true);

  // Keyboard navigation moves a single selection; Space toggles multi-selection.
  liveRows[2].focus();
  list.dispatchEvent(Object.assign(new doc.defaultView.CustomEvent("keydown"), { key: "Home" }));
  assert.equal(liveRows[0].getAttribute("aria-selected"), "true");
  assert.equal(liveRows[1].getAttribute("aria-selected"), "false");
  assert.equal(liveRows[2].getAttribute("aria-selected"), "false");
  list.dispatchEvent(Object.assign(new doc.defaultView.CustomEvent("keydown"), { key: "ArrowDown" }));
  assert.equal(liveRows[1].getAttribute("aria-selected"), "true");
  liveRows[0].dispatchEvent(Object.assign(new doc.defaultView.CustomEvent("click"), { ctrlKey: true }));
  assert.equal(liveRows[0].getAttribute("aria-selected"), "true");
  list.dispatchEvent(Object.assign(new doc.defaultView.CustomEvent("keydown"), { key: " " }));
  assert.equal(liveRows[0].getAttribute("aria-selected"), "false", "Space는 다중 선택에서 행을 뺀다");
  assert.equal(liveRows[1].getAttribute("aria-selected"), "true");
  list.dispatchEvent(Object.assign(new doc.defaultView.CustomEvent("keydown"), { key: " " }));
  assert.equal(liveRows[0].getAttribute("aria-selected"), "true");
  assert.equal(switchBtn.disabled, true);

  // Help buttons toggle pressed state, dispatch eo-dialog-help and notify onHelp.
  const helpEvents = [];
  dialog.addEventListener("eo-dialog-help", (event) => helpEvents.push(event.detail));
  const titleHelp = allElements(dialog).find((el) => el.classList.contains("dialog-help"));
  const sideHelp = allElements(dialog).find((el) => el.classList.contains("hwp-window-help"));
  assert.equal(titleHelp.dataset.dialogHelp, "window-list");
  assert.equal(sideHelp.dataset.dialogHelp, "window-list");
  titleHelp.click();
  assert.equal(titleHelp.getAttribute("aria-pressed"), "true");
  assert.equal(sideHelp.getAttribute("aria-pressed"), "true");
  assert.deepEqual(helpEvents, [{ dialogId: "hwp-window-list-dialog", topic: "window-list", open: true }]);
  assert.deepEqual(calls.help, [true]);
  sideHelp.click();
  assert.equal(titleHelp.getAttribute("aria-pressed"), "false");
  assert.equal(helpEvents.at(-1).open, false);
  assert.deepEqual(calls.help, [true, false]);

  // One selected row: 창 전환 focuses that window and closes the dialog (resolves the promise).
  liveRows[0].click();
  assert.equal(liveRows[0].getAttribute("aria-selected"), "true");
  assert.equal(switchBtn.disabled, false);
  switchBtn.click();
  await flush();
  assert.deepEqual(calls.focus, ["w1"]);
  assert.equal(dialogOf(doc), null, "창 전환 후 대화상자가 닫힌다");
  assert.equal(await promise, undefined);
  assert.equal(byClass(doc.body, "modal-overlay").length, 0);
});

test("PD-1152 HWP 창 목록 dialog keeps open on failed switch, closes with Escape/backdrop and reports callback failures", async () => {
  // A failed switch keeps the dialog and tells the user.
  let focusTries = 0;
  const doc = createFakeDocument();
  const feedback = [];
  openDialog(
    doc,
    null,
    [
      { id: "w1", title: "보고서.hwp", active: false, path: "C:\\보고서.hwp" },
      { id: "w2", title: "메모.hwp", active: true, path: "C:\\메모.hwp" },
    ],
    {
      onFocus: async () => { focusTries += 1; return false; },
      onSave: async () => { throw new Error("저장 실패"); },
      onFeedback: (message) => feedback.push(message),
    },
  );
  let dialog = dialogOf(doc);
  const switchBtn = byAction(dialog, "switch");
  switchBtn.click();
  await flush();
  assert.equal(focusTries, 1);
  assert.deepEqual(feedback, ["선택한 창으로 전환하지 못했습니다"]);
  assert.equal(dialogOf(doc), dialog, "전환 실패 시 대화상자가 유지된다");

  // Callback errors turn into feedback instead of breaking the dialog.
  byAction(dialog, "save").click();
  await flush();
  assert.deepEqual(feedback.slice(1), ["선택한 창을 저장하지 못했습니다"]);
  assert.equal(dialogOf(doc), dialog);

  // Escape closes; background inert is restored and focus returns to the opener.
  const d2 = createFakeDocument();
  d2.body.appendChild(d2.createElement("main"));
  const opener = d2.createElement("button");
  d2.body.appendChild(opener);
  opener.focus();
  openDialog(
    d2,
    null,
    [{ id: "w1", title: "보고서.hwp", active: true, path: "C:\\보고서.hwp" }],
    { onArrange: async () => { throw new Error("실패"); } },
  );
  const dialog2 = dialogOf(d2);
  assert.equal(d2.body.children.filter((el) => el.classList.contains("modal-overlay")).length, 1);
  d2.dispatchKey({ key: "Escape" });
  assert.equal(dialogOf(d2), null);
  assert.equal(d2.activeElement, opener, "닫으면 열었던 요소로 포커스를 돌려준다");
  assert.equal(d2.body.children.find((el) => el.tagName === "MAIN").inert, false);

  // Backdrop click closes; close buttons close; focus trap wraps with Tab.
  const d3 = createFakeDocument();
  openDialog(
    d3,
    null,
    [{ id: "w1", title: "보고서.hwp", active: true, path: "C:\\보고서.hwp" }],
    {},
  );
  const overlay3 = d3.body.children.find((el) => el.classList.contains("modal-overlay"));
  overlay3.click();
  assert.equal(dialogOf(d3), null, "바깥 누름으로 닫힌다");

  const d4 = createFakeDocument();
  openDialog(
    d4,
    null,
    [],
    {},
  );
  const dialog4 = dialogOf(d4);
  assert.equal(allElements(dialog4).filter((el) => el.getAttribute("role") === "option").length, 0);
  assert.equal(byAction(dialog4, "save").disabled, true);
  assert.equal(byAction(dialog4, "switch").disabled, true);
  const stops = allElements(dialog4).filter((el) => el.tagName === "BUTTON" && !el.disabled);
  stops.at(-1).focus();
  const tab = d4.dispatchKey({ key: "Tab" });
  assert.equal(tab.defaultPrevented, true, "포커스가 밖으로 나가지 않도록 Tab을 가둔다");
  assert.equal(d4.activeElement, stops[0]);

  byAction(dialog4, "close").click();
  assert.equal(dialogOf(d4), null);

  const d5 = createFakeDocument();
  openDialog(
    d5,
    null,
    [{ id: "w1", title: "보고서.hwp", active: true, path: "" }],
    {},
  );
  byClass(dialogOf(d5), "dialog-close")[0].click();
  assert.equal(dialogOf(d5), null);
});

function createBridgeHost(overrides = {}) {
  const env = {
    location: { search: "?module=HWP&win=w-1", protocol: "tauri:" },
    document: null,
  };
  loadUiModule(path.join(UI_DIR, "window-bridge.js"), env);
  const calls = [];
  const responses = {
    listDocumentWindows: [],
    arrangeDocumentWindows: 0,
    saveDocumentWindows: [],
    reportWindowSaveResult: true,
    ...overrides.responses,
  };
  const desktopBridge = {
    isAvailable: () => true,
    windowCommand: async (key, args) => {
      calls.push({ key, args });
      if (typeof responses[key] === "function") return responses[key](args);
      return responses[key] ?? null;
    },
  };
  const doc = {
    title: "",
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener: () => {},
  };
  const bridge = env.__CONSORSOFFICE_WINDOW_BRIDGE__.createWindowBridge({
    document: doc,
    env,
    desktopBridge,
    getActiveModule: () => "HWP",
    isDirty: () => Boolean(overrides.isDirty?.()),
    settleDirty: overrides.settleDirty,
    save: overrides.save,
    setFeedback: overrides.setFeedback,
  });
  return { env, bridge, calls };
}

test("PD-1152 window-bridge keeps paths display-only and validates ids on list/arrange/batch save", async () => {
  const rows = [
    { id: "w1", title: " 공문.hwpx:1 ", active: false, path: "C:\\문서\\공문.hwpx" },
    { id: "w2", title: "공문.hwpx:2", active: true, path: "C:\\문서\\공문.hwpx" },
    { id: "../evil", title: "탈출", active: false, path: "C:\\evil" },
    { id: "w3", title: "제어", active: false, path: "C:\\문서\\\u0007나쁜.hwp" },
    { id: "w4", title: "긺", active: false, path: "x".repeat(4097) },
    { id: "w5", title: "숫자", active: false, path: 7 },
    { id: "w6", title: "없음", active: true },
    { id: "w7", title: 42, active: true, path: "C:\\ok" },
  ];
  const { bridge, calls } = createBridgeHost({ responses: { listDocumentWindows: rows } });
  const listed = await bridge.listDocumentWindows();
  assert.deepEqual(listed, [
    { id: "w1", title: "공문.hwpx:1", active: false, path: "C:\\문서\\공문.hwpx" },
    { id: "w2", title: "공문.hwpx:2", active: true, path: "C:\\문서\\공문.hwpx" },
    { id: "w3", title: "제어", active: false, path: "" },
    { id: "w4", title: "긺", active: false, path: "" },
    { id: "w5", title: "숫자", active: false, path: "" },
    { id: "w6", title: "없음", active: true, path: "" },
  ]);
  assert.deepEqual(calls.map((c) => c.key), ["listDocumentWindows"]);
  assert.deepEqual(calls[0].args, {});

  // arrangeDocumentWindows narrows to selected ids, dedupes and drops malformed ids.
  calls.length = 0;
  const arranged = await bridge.arrangeDocumentWindows("horizontal", ["w1", " w2 ", "w1", "../bad", ""]);
  assert.equal(arranged, 0);
  assert.deepEqual(calls.at(-1), { key: "arrangeDocumentWindows", args: { mode: "horizontal", windowIds: ["w1", "w2"] } });
  await bridge.arrangeDocumentWindows("tile");
  assert.deepEqual(calls.at(-1), { key: "arrangeDocumentWindows", args: { mode: "tile" } });
  await bridge.arrangeDocumentWindows("tile", ["../bad"]);
  assert.deepEqual(calls.at(-1), { key: "arrangeDocumentWindows", args: { mode: "tile" } });

  // saveDocumentWindows sends only opaque ids and keeps only boolean outcomes.
  calls.length = 0;
  const saveHost = createBridgeHost({
    responses: {
      saveDocumentWindows: [
        { id: "w1", saved: true },
        { id: "w2", saved: false },
        { id: "../bad", saved: true },
        { id: "w3", saved: "yes" },
      ],
    },
  });
  const saved = await saveHost.bridge.saveDocumentWindows(["w1", "w2", "bad/id", "w1"]);
  assert.deepEqual(saved, [
    { id: "w1", saved: true },
    { id: "w2", saved: false },
    { id: "w3", saved: false },
  ]);
  assert.deepEqual(saveHost.calls.at(-1), { key: "saveDocumentWindows", args: { windowIds: ["w1", "w2", "w1"] } });
  assert.deepEqual(await saveHost.bridge.saveDocumentWindows(["../bad"]), []);
  assert.deepEqual(await saveHost.bridge.saveDocumentWindows([]), []);

  // reportWindowSaveResult refuses malformed tokens before calling the shell.
  calls.length = 0;
  assert.equal(await bridge.reportWindowSaveResult("../bad", true), false);
  assert.deepEqual(calls, []);
  assert.equal(await bridge.reportWindowSaveResult("save-token_1", true), true);
  assert.deepEqual(calls.at(-1), { key: "reportWindowSaveResult", args: { token: "save-token_1", saved: true } });
  assert.equal(await bridge.reportWindowSaveResult("save-token_2", "yes"), true);
  assert.deepEqual(calls.at(-1), { key: "reportWindowSaveResult", args: { token: "save-token_2", saved: false } });
});

test("PD-1152 window-bridge save request runs this window's ordinary save flow and reports only the outcome", async () => {
  const events = [];
  const host = createBridgeHost({
    isDirty: () => true,
    settleDirty: async () => { events.push("settle"); },
    save: async () => { events.push("save"); return true; },
  });
  host.bridge.bindUi();
  const requestSave = host.env.__CONSORSOFFICE_SAVE_REQUEST__;
  assert.equal(typeof requestSave, "function");

  // A token from anywhere else is refused before anything is saved or reported.
  assert.equal(await requestSave("../bad"), false);
  assert.equal(await requestSave(""), false);
  assert.deepEqual(events, []);
  assert.deepEqual(host.calls.map((c) => c.key), []);

  // A valid token runs settle → save → report with only the boolean outcome.
  host.calls.length = 0;
  assert.equal(await requestSave("save-abc_123"), true);
  assert.deepEqual(events, ["settle", "save"]);
  assert.deepEqual(host.calls, [{ key: "reportWindowSaveResult", args: { token: "save-abc_123", saved: true } }]);

  // Saving failure (throw) reports saved=false, never a path or error text.
  const failing = createBridgeHost({
    isDirty: () => true,
    settleDirty: async () => {},
    save: async () => { throw new Error("C:\\비밀\\경로"); },
  });
  failing.bridge.bindUi();
  failing.calls.length = 0;
  assert.equal(await failing.env.__CONSORSOFFICE_SAVE_REQUEST__("save-fail_1"), false);
  assert.deepEqual(failing.calls, [{ key: "reportWindowSaveResult", args: { token: "save-fail_1", saved: false } }]);

  // A cancelled save (false) is reported as not saved.
  const cancelled = createBridgeHost({
    isDirty: () => true,
    save: async () => false,
  });
  cancelled.bridge.bindUi();
  cancelled.calls.length = 0;
  assert.equal(await cancelled.env.__CONSORSOFFICE_SAVE_REQUEST__("save-cancel_1"), false);
  assert.deepEqual(cancelled.calls, [{ key: "reportWindowSaveResult", args: { token: "save-cancel_1", saved: false } }]);

  // Unmanaged hosts (no query string) expose no save request at all.
  const unmanaged = { document: { title: "", querySelectorAll: () => [] } };
  loadUiModule(path.join(UI_DIR, "window-bridge.js"), unmanaged);
  const unmanagedBridge = unmanaged.__CONSORSOFFICE_WINDOW_BRIDGE__.createWindowBridge({
    document: unmanaged.document,
    env: {},
    desktopBridge: { isAvailable: () => true, windowCommand: async () => null },
  });
  unmanagedBridge.bindUi();
  assert.equal(unmanaged.__CONSORSOFFICE_SAVE_REQUEST__, undefined);
});

test("PD-1152 doc-window-actions wires view-window-list to the dialog with feedback and fallback", async () => {
  const doc = createFakeDocument();
  const env = {
    document: doc,
    localStorage: createMemoryStorage(),
    innerWidth: 1280,
    innerHeight: 860,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  loadUiModule(path.join(UI_DIR, "doc-window-actions.js"), env);

  const feedback = [];
  const focused = [];
  const savedCalls = [];
  const arrangedCalls = [];
  let rows = [
    { id: "w1", title: "공문.hwpx:1", active: false, path: "C:\\문서\\공문.hwpx" },
    { id: "w2", title: "공문.hwpx:2", active: true, path: "C:\\문서\\공문.hwpx" },
  ];
  let saveResults = [
    { id: "w1", saved: true },
    { id: "w2", saved: true },
  ];
  let arrangeCount = 2;
  let focusResult = true;
  let listError = false;
  const actions = env.__CONSORSOFFICE_CREATE_DOC_WINDOW_ACTIONS__({
    getActiveModule: () => "HWP",
    windowBridge: {
      listDocumentWindows: async () => {
        if (listError) throw new Error("실패");
        return rows;
      },
      saveDocumentWindows: async (ids) => {
        savedCalls.push(ids);
        return saveResults;
      },
      arrangeDocumentWindows: async (mode, ids) => {
        arrangedCalls.push({ mode, ids });
        return arrangeCount;
      },
      focusDocumentWindow: async (id) => {
        focused.push(id);
        return focusResult;
      },
      getDocumentName: () => "공문.hwpx",
    },
    setStatusFeedback: (message) => feedback.push(message),
  });

  const opened = [];
  env.__CONSORSOFFICE_WINDOW_LIST_DIALOG__ = {
    open: async (targetDoc, entries, options) => {
      opened.push({ targetDoc, entries, options });
      return undefined;
    },
  };

  // run("view-window-list") opens the dialog with the listed rows (paths included for display).
  assert.equal(actions.run("view-window-list"), true);
  await flush();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].targetDoc, doc);
  assert.deepEqual(opened[0].entries, rows);
  const options = opened[0].options;

  // onFocus forwards true/false only.
  assert.equal(await options.onFocus("w1"), true);
  focusResult = false;
  assert.equal(await options.onFocus("w1"), false);
  focusResult = true;
  assert.deepEqual(focused, ["w1", "w1"]);

  // onSave refreshes the list and reports saved counts; paths never leave entries.
  rows = [
    { id: "w1", title: "공문.hwpx:1", active: false, path: "C:\\문서\\공문.hwpx" },
    { id: "w2", title: "공문.hwpx:2", active: true, path: "C:\\문서\\공문.hwpx" },
  ];
  assert.deepEqual(await options.onSave(["w1", "w2"]), rows);
  assert.deepEqual(savedCalls.at(-1), ["w1", "w2"]);
  assert.deepEqual(feedback.at(-1), "2개 문서 창을 저장했습니다");

  saveResults = [
    { id: "w1", saved: true },
    { id: "w2", saved: false },
  ];
  await options.onSave(["w1", "w2"]);
  assert.deepEqual(feedback.at(-1), "1개 문서 창을 저장하고 1개는 저장하지 못했습니다");

  saveResults = [];
  await options.onSave(["w1"]);
  assert.deepEqual(feedback.at(-1), "선택한 창을 저장하지 못했습니다");

  // onArrange forwards the selected ids and reports horizontal/vertical outcomes.
  await options.onArrange("horizontal", ["w1", "w2"]);
  await options.onArrange("vertical", ["w2"]);
  assert.deepEqual(arrangedCalls, [
    { mode: "horizontal", ids: ["w1", "w2"] },
    { mode: "vertical", ids: ["w2"] },
  ]);
  assert.deepEqual(feedback.slice(-2), [
    "2개 문서 창을 가로로 배열했습니다",
    "2개 문서 창을 세로로 배열했습니다",
  ]);
  arrangeCount = 0;
  await options.onArrange("vertical", ["w2"]);
  assert.equal(feedback.at(-1), "세로로 배열하지 못했습니다");
  arrangeCount = 2;

  // An empty or failed listing falls back to the current window.
  listError = true;
  await actions.openWindowList();
  assert.deepEqual(opened.at(-1).entries, [{ id: "current", title: "공문.hwpx", active: true, path: "" }]);
  listError = false;
  rows = [];
  await actions.openWindowList();
  assert.deepEqual(opened.at(-1).entries, [{ id: "current", title: "공문.hwpx", active: true, path: "" }]);

  // Non-shared modules do not open the HWP window list.
  const pdf = env.__CONSORSOFFICE_CREATE_DOC_WINDOW_ACTIONS__({
    getActiveModule: () => "PDF",
    windowBridge: { listDocumentWindows: async () => rows },
    setStatusFeedback: () => {},
  });
  const before = opened.length;
  await pdf.openWindowList();
  assert.equal(opened.length, before);
});

test("PD-1152 HWP 창 목록 menu wiring, native menu, capabilities and assets stay in lockstep", () => {
  const indexHtml = read("crates/consorsoffice-app/ui/index.html");
  const studioHtml = read("apps/hwp-studio/index.html");
  const shellMenu = read("apps/hwp-studio/src/embed/shell-menu.ts");
  const hwpHost = read("crates/consorsoffice-app/ui/hwp-host.js");
  const workspace = read("crates/consorsoffice-app/ui/workspace-session.js");
  const nativeDoc = read("crates/consorsoffice-app/ui/native-menu-doc.js");
  const itemsDoc = read("crates/consorsoffice-desktop/src/native_menu/items_doc.rs");
  const layoutHwp = read("crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs");
  const shellChrome = read("crates/consorsoffice-app/ui/shell-chrome.js");
  const appJs = read("crates/consorsoffice-app/ui/app.js");
  const icons = read("crates/consorsoffice-app/ui/icons.js");
  const tokens = read("crates/consorsoffice-app/ui/tokens.css");
  const homeCss = read("crates/consorsoffice-app/ui/home.css");
  const desktopBridge = read("crates/consorsoffice-app/ui/desktop-bridge.js");
  const overrides = read("apps/hwp-studio/src/eo-overrides.css");
  const assets = read("crates/consorsoffice-app/src/self_test_assets.rs");
  const hygiene = read("scripts/check-repo-hygiene.mjs");
  const windowsRs = read("crates/consorsoffice-desktop/src/windows.rs");
  const commandsRs = read("crates/consorsoffice-desktop/src/window_commands.rs");
  const appCommands = read("crates/consorsoffice-desktop/src/app_commands.rs");
  const capability = read("crates/consorsoffice-desktop/capabilities/main-window.json");
  const mainRs = read("crates/consorsoffice-desktop/src/main.rs");

  // Web UI menu item, HWP editor menu item and whitelists.
  assert.match(indexHtml, /data-kinds="HWP" data-studio-menu-cmd="view-window-list"[^>]*>.*?창 목록\(L\)…/);
  assert.match(indexHtml, /<script src="\.\/window-list-dialog\.js"><\/script>/);
  assert.match(studioHtml, /data-shell-cmd="window-list"[^>]*>.*?창 목록\(L\)…/);
  assert.match(shellMenu, /['"]window-list['"]/);
  assert.match(hwpHost, /"window-list"/);
  assert.match(workspace, /"view-window-list": \["HWP"\]/);
  assert.match(workspace, /"view-window-list"/);
  assert.match(shellChrome, /case "window-list":/);
  assert.match(appJs, /windowList: \(\) =>/);
  assert.match(desktopBridge, /saveDocumentWindows: "save_document_windows"/);
  assert.match(desktopBridge, /reportWindowSaveResult: "report_window_save_result"/);

  // Native macOS menu item and page command mapping.
  assert.match(itemsDoc, /sc!\("view:doc-window-list", "창 목록\(L\)…", "view-window-list"\)/);
  assert.match(layoutHwp, /"view:doc-switch-windows",\s*"view:doc-new-window",\s*"view:doc-window-list",/);
  assert.match(nativeDoc, /"view:doc-window-list": "studio-cmd:view-window-list"/);

  // Icons, tokens and styles.
  assert.match(icons, /"window-list-save":/);
  assert.match(icons, /"window-list-arrange-horizontal":/);
  assert.match(icons, /"window-list-arrange-vertical":/);
  assert.match(tokens, /--modal-window-list-dialog-width:/);
  assert.match(tokens, /--modal-window-list-tool-size:/);
  assert.match(homeCss, /\.hwp-window-dialog\s*\{/);
  assert.match(homeCss, /\.hwp-window-row\[aria-selected="true"\]/);
  assert.match(overrides, /\.md-icon\.icon-window-list\s*\{[^}]*background-image:/);

  // Rust display-only path contract and batch save/arrange commands.
  assert.match(windowsRs, /pub path: Option<String>/);
  assert.match(windowsRs, /display-only/);
  assert.match(commandsRs, /SAVE_REQUEST_SCRIPT_PREFIX/);
  assert.match(commandsRs, /fn fail_save_requests_for/);
  assert.match(commandsRs, /pub async fn save_document_windows/);
  assert.match(commandsRs, /pub async fn report_window_save_result/);
  assert.match(commandsRs, /files\s*\.\s*get\(&item\.id\)\s*\.\s*map\(\|tracked\| tracked\.shown/);
  assert.match(commandsRs, /window_ids: Option<Vec<String>>/);
  assert.match(appCommands, /"save_document_windows"/);
  assert.match(appCommands, /"report_window_save_result"/);
  assert.match(capability, /"allow-save-document-windows"/);
  assert.match(capability, /"allow-report-window-save-result"/);
  assert.match(mainRs, /window_commands::save_document_windows/);
  assert.match(mainRs, /window_commands::report_window_save_result/);

  // Asset registration and hygiene allowlist.
  assert.match(assets, /include_str!\("\.\.\/ui\/window-list-dialog\.js"\)/);
  assert.match(assets, /__CONSORSOFFICE_WINDOW_LIST_DIALOG__/);
  assert.match(assets, /\.\/window-list-dialog\.js/);
  assert.match(hygiene, /"crates\/consorsoffice-app\/ui\/window-list-dialog\.js"/);
});
