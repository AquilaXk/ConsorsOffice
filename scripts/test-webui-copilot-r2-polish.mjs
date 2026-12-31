import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const UI = (name) => path.join(ROOT, "crates/consorsoffice-app/ui", name);

function loadUiModule(filePath, hostEnv) {
  const code = fs.readFileSync(filePath, "utf8");
  const sandbox = {
    globalThis: null,
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    WeakMap,
    Promise,
    Date,
    RegExp,
    Error,
    JSON,
    Intl,
    TextEncoder,
    Uint8Array,
    Float64Array,
    Buffer,
    structuredClone,
    setTimeout,
    clearTimeout,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    __CONSORSOFFICE_HOST_ENV__: hostEnv,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: filePath });
  return hostEnv;
}

function makeStyle() {
  const map = new Map();
  return {
    _map: map,
    setProperty(k, v) { map.set(String(k), String(v)); },
    getPropertyValue(k) { return map.get(String(k)) ?? ""; },
    removeProperty(k) { map.delete(String(k)); },
    get left() { return map.get("left") ?? ""; },
    set left(v) { map.set("left", String(v)); },
    get top() { return map.get("top") ?? ""; },
    set top(v) { map.set("top", String(v)); },
    get right() { return map.get("right") ?? ""; },
    set right(v) { map.set("right", String(v)); },
    get width() { return map.get("width") ?? ""; },
    set width(v) { map.set("width", String(v)); },
    get height() { return map.get("height") ?? ""; },
    set height(v) { map.set("height", String(v)); },
    get zoom() { return map.get("zoom") ?? ""; },
    set zoom(v) { map.set("zoom", String(v)); },
    get display() { return map.get("display") ?? ""; },
    set display(v) { map.set("display", String(v)); },
    get maxHeight() { return map.get("maxHeight") ?? ""; },
    set maxHeight(v) { map.set("maxHeight", String(v)); },
  };
}

function makeClassList(el) {
  const set = new Set();
  const syncFrom = () => {
    set.clear();
    for (const c of String(el._className || "").split(/\s+/).filter(Boolean)) set.add(c);
  };
  const syncTo = () => { el._className = [...set].join(" "); };
  return {
    add(...names) { syncFrom(); for (const n of names) if (n) set.add(n); syncTo(); },
    remove(...names) { syncFrom(); for (const n of names) set.delete(n); syncTo(); },
    toggle(n, force) {
      syncFrom();
      const next = force === undefined ? !set.has(n) : Boolean(force);
      if (next) set.add(n); else set.delete(n);
      syncTo();
      return next;
    },
    contains(n) { syncFrom(); return set.has(n); },
  };
}

function matchesCompound(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  let cur = compound;
  let negatedHidden = false;
  if (cur.includes(":not([hidden])")) {
    negatedHidden = true;
    cur = cur.replace(":not([hidden])", "");
  }
  if (negatedHidden && el.hidden) return false;
  const idMatch = /#([A-Za-z0-9_-]+)/.exec(cur);
  if (idMatch && el.id !== idMatch[1]) return false;
  for (const cm of cur.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(cm[1])) return false;
  }
  const tagMatch = /^([a-zA-Z][\w-]*)/.exec(cur);
  if (tagMatch && el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
  for (const am of cur.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    const attrName = am[1];
    const attrVal = am[2];
    const actual = attrName === "open"
      ? (el.open ? "" : null)
      : (attrName === "type" && el.type ? el.type : el.getAttribute(attrName));
    if (actual === null || actual === undefined) return false;
    if (attrVal !== undefined && String(actual) !== attrVal) return false;
  }
  return true;
}

function matchesSimple(el, selector) {
  if (!el || el.nodeType !== 1) return false;
  const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const tokens = part.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    if (!matchesCompound(el, tokens[tokens.length - 1])) continue;
    if (tokens.length === 1) return true;
    let cur = el.parentElement;
    let ti = tokens.length - 2;
    while (cur && ti >= 0) {
      if (matchesCompound(cur, tokens[ti])) ti -= 1;
      cur = cur.parentElement;
    }
    if (ti < 0) return true;
  }
  return false;
}

function makeEl(tag, id = "") {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    nodeType: 1,
    tagName: String(tag || "div").toUpperCase(),
    id,
    _className: "",
    get className() { return this._className; },
    set className(v) { this._className = String(v || ""); },
    hidden: false,
    disabled: false,
    value: "",
    tabIndex: -1,
    offsetWidth: 0,
    offsetHeight: 0,
    scrollTop: 0,
    scrollLeft: 0,
    clientWidth: 800,
    clientHeight: 600,
    style: makeStyle(),
    dataset: new Proxy({}, {
      set(target, prop, val) {
        target[prop] = String(val);
        const attr = "data-" + String(prop).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        attrs.set(attr, String(val));
        return true;
      },
      deleteProperty(target, prop) {
        delete target[prop];
        const attr = "data-" + String(prop).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        attrs.delete(attr);
        return true;
      },
    }),
    children: [],
    childNodes: [],
    parentElement: null,
    parentNode: null,
    _text: "",
    _rect: { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 },
    _focused: false,
    get textContent() {
      if (this.childNodes.length === 0) return this._text;
      return this.childNodes.map((c) => c.textContent ?? "").join("");
    },
    set textContent(v) {
      this._text = String(v ?? "");
      this.children.length = 0;
      this.childNodes.length = 0;
    },
    appendChild(child) {
      if (!child) return child;
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.appendChild(c);
        child.childNodes.length = 0;
        child.children.length = 0;
        return child;
      }
      child.parentElement = this;
      child.parentNode = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      this.children.length = 0;
      this.childNodes.length = 0;
      this._text = "";
      for (const n of nodes) this.appendChild(n);
    },
    remove() {
      const p = this.parentElement;
      if (!p) return;
      p.children = p.children.filter((c) => c !== this);
      p.childNodes = p.childNodes.filter((c) => c !== this);
      this.parentElement = null;
      this.parentNode = null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") this.id = String(v);
      if (k === "class") this.className = String(v);
      if (k === "tabindex") this.tabIndex = Number(v);
      if (k.startsWith("data-")) {
        const prop = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[prop] = String(v);
      }
    },
    getAttribute(k) {
      if (k === "tabindex" && attrs.has("tabindex")) return attrs.get("tabindex");
      if (k === "tabindex" && this.tabIndex !== undefined && this.tabIndex !== -1) return String(this.tabIndex);
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      const event = { target: this, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return true;
    },
    click() { this.dispatchEvent({ type: "click" }); },
    focus() { this._focused = true; },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement || cur.parentNode;
      }
      return false;
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSimple(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (matchesSimple(ch, selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    getBoundingClientRect() { return { ...this._rect }; },
  };
  el.classList = makeClassList(el);
  return el;
}

function makeDoc() {
  const body = makeEl("body");
  const documentElement = makeEl("html");
  documentElement.clientWidth = 1280;
  documentElement.clientHeight = 800;
  documentElement.appendChild(body);
  const listeners = new Map();
  const doc = {
    body,
    documentElement,
    activeElement: null,
    createElement(tag) { return makeEl(tag); },
    createElementNS(_ns, tag) { return makeEl(tag); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text ?? "") }; },
    createDocumentFragment() {
      return {
        nodeType: 11,
        children: [],
        childNodes: [],
        appendChild(ch) {
          this.childNodes.push(ch);
          if (ch.nodeType === 1) this.children.push(ch);
          return ch;
        },
      };
    },
    getElementById(id) {
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (ch.id === id) return ch;
          const found = walk(ch);
          if (found) return found;
        }
        return null;
      };
      return walk(documentElement);
    },
    querySelector(sel) { return documentElement.querySelector(sel); },
    querySelectorAll(sel) { return documentElement.querySelectorAll(sel); },
    contains(node) { return documentElement.contains(node); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      const event = { target: body, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return true;
    },
  };
  return doc;
}

// ---------------------------------------------------------------------------
// 1. P0-2: CSS Layout Collapses, Camera Badge, Ticker, Audit Bar Positioning & Esc Guard
// ---------------------------------------------------------------------------

test("P0-2: copilot.css defines camera-badge fixed bottom-right, presence-ticker truncation, audit drawer/table/errors, plan checklist, cite chip, and HWP field table without forbidden radius tokens", () => {
  const css = readText(UI("copilot.css"));
  const strip = css.replace(/\/\*[\s\S]*?\*\//g, "");

  assert.equal(strip.includes("--control-radius"), false, "copilot.css must never use --control-radius");
  assert.equal(strip.includes("--button-radius"), false, "copilot.css must never use --button-radius");

  const badgeBlock = strip.match(/\.eo-copilot-camera-badge\s*\{[^}]*\}/);
  assert.ok(badgeBlock, ".eo-copilot-camera-badge must have its own dedicated CSS block");
  assert.match(badgeBlock[0], /position\s*:\s*fixed/, "camera badge must be position: fixed");
  assert.match(badgeBlock[0], /bottom\s*:/, "camera badge must anchor at bottom");
  assert.match(badgeBlock[0], /right\s*:/, "camera badge must anchor at right");
  assert.match(badgeBlock[0], /cursor\s*:\s*default/, "camera badge container must use cursor: default");

  assert.match(strip, /\.eo-copilot-presence-ticker[\s\S]*?overflow\s*:\s*hidden[\s\S]*?text-overflow\s*:\s*ellipsis[\s\S]*?white-space\s*:\s*nowrap/, "presence ticker must truncate cleanly in narrow 272-320px panels");
  assert.match(strip, /\.eo-copilot-presence-ticker[\s\S]*?min-width\s*:\s*0/);

  for (const sel of [
    ".eo-copilot-audit-drawer",
    ".eo-copilot-audit-sample-table",
    ".eo-copilot-audit-errors",
    ".eo-copilot-audit-error-item",
    ".eo-copilot-plan-checklist",
    ".eo-copilot-cite-chip",
    ".eo-copilot-hwp-fields-table",
  ]) {
    assert.ok(strip.includes(sel), `copilot.css must define ${sel}`);
  }
});

test("P0-2: camera badge offsets left of open #eo-copilot-shell and auditBar avoids ribbon/shell overlap and protects open popups/inline editor from Esc", () => {
  const doc = makeDoc();
  const win = { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
  const env = { document: doc, win };
  loadUiModule(UI("copilot-presence.js"), env);
  loadUiModule(UI("copilot-audit-bar.js"), env);

  const shell = doc.createElement("aside");
  shell.id = "eo-copilot-shell";
  shell.offsetWidth = 340;
  shell._rect = { left: 940, top: 0, width: 340, height: 800, right: 1280, bottom: 800 };
  doc.body.appendChild(shell);

  const ribbon = doc.createElement("div");
  ribbon.id = "ribbon-bar";
  ribbon._rect = { left: 0, top: 0, width: 1280, height: 112, right: 1280, bottom: 112 };
  doc.body.appendChild(ribbon);

  // Camera badge positions to the left of open #eo-copilot-shell.
  const presence = env.__CONSORSOFFICE_COPILOT_PRESENCE__.createCopilotPresence({ document: doc, win });
  const fsm = {
    getState: () => ({ phase: "EDITING", camera: "DETACHED_BADGE", targetDirection: "down", targetLabel: "B2:B50" }),
    clickFollow: () => true,
    userInputDetach: () => {},
    subscribe: () => () => {},
  };
  const unbind = presence.bindCameraFsm(fsm, { document: doc, win });
  const badge = doc.querySelector(".eo-copilot-camera-badge");
  assert.ok(badge, "camera badge mounted");
  const rightProp = badge.style.getPropertyValue("--copilot-camera-badge-right") || badge.style.getPropertyValue("right");
  assert.ok(Number.parseFloat(rightProp) >= 340, `camera badge right offset (${rightProp}) must clear open 340px copilot shell`);
  unbind();

  // Audit bar subtracts open #eo-copilot-shell width and stays below ribbon.
  let rejected = 0;
  const auditBar = env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__.createFormulaAuditBar({
    document: doc,
    win,
    onReject: () => { rejected += 1; },
  });
  const bar = auditBar.show({ phase: "STAGED_REVIEW", formula: "=SUM(A1:A10)", changedCount: 10 });
  assert.equal(bar.tabIndex, -1, "audit bar supports programmatic keyboard focus via tabindex=-1");
  assert.equal(typeof auditBar.focus, "function", "auditBar exposes focus()");
  const leftPx = Number.parseFloat(bar.style.getPropertyValue("left"));
  const topPx = Number.parseFloat(bar.style.getPropertyValue("top"));
  assert.ok(leftPx + 420 <= 1280 - 340, `audit bar right edge (${leftPx + 420}) must not overlap open shell (940)`);
  assert.ok(topPx >= 112, `audit bar top (${topPx}) must be below 112px ribbon`);

  // No redundant inline sizing injected on buttons.
  const firstBtn = bar.querySelector("button[data-audit-action]");
  assert.equal(firstBtn.style.getPropertyValue("border-radius"), "", "button styling must come from copilot.css, not inline style");

  // Esc must NOT reject when popup, model menu, or sheet inline editor is open/focused.
  const popup = doc.createElement("div");
  popup.className = "eo-copilot-popup";
  popup.hidden = false;
  doc.body.appendChild(popup);
  doc.dispatchEvent({ type: "keydown", key: "Escape", target: doc.body });
  assert.equal(auditBar.isVisible(), true, "open .eo-copilot-popup must block auditBar global Escape");
  popup.hidden = true;

  const modelMenu = doc.createElement("div");
  modelMenu.id = "copilot-model-menu";
  modelMenu.hidden = false;
  doc.body.appendChild(modelMenu);
  doc.dispatchEvent({ type: "keydown", key: "Escape", target: doc.body });
  assert.equal(auditBar.isVisible(), true, "open #copilot-model-menu must block auditBar global Escape");
  modelMenu.hidden = true;

  const inlineEditor = doc.createElement("input");
  inlineEditor.id = "sheet-inline-editor";
  inlineEditor.hidden = false;
  doc.body.appendChild(inlineEditor);
  doc.dispatchEvent({ type: "keydown", key: "Escape", target: inlineEditor });
  assert.equal(auditBar.isVisible(), true, "visible #sheet-inline-editor must block auditBar global Escape");
  inlineEditor.hidden = true;

  // Now with nothing open, global Esc rejects cleanly.
  doc.dispatchEvent({ type: "keydown", key: "Escape", target: doc.body });
  assert.equal(auditBar.isVisible(), false, "global Escape rejects audit bar when no popup/editor is open");
  assert.equal(rejected, 1);
  auditBar.destroy();
});

// ---------------------------------------------------------------------------
// 2. P0-1 Zoom Coordinate Alignment, P1-6 Single-Item Inline ✓/✕, P1-10 Sweep Labels
// ---------------------------------------------------------------------------

test("P0-1 & P1-6 & P1-10: overlays divide screen rects by zoom visualScale (no zoom^2), DOC 1-item shows inline ✓/✕, and sweep uses official Korean labels", () => {
  const doc = makeDoc();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => "", fontSize: "14px", lineHeight: "21px", marginBottom: "8px" }),
  };
  const env = { document: doc, win };
  loadUiModule(UI("zoom-range.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-preview.js"), env);
  loadUiModule(UI("copilot-sweep.js"), env);

  // Sweep counter labels (P1-10)
  const sweepApi = env.__CONSORSOFFICE_COPILOT_SWEEP__;
  assert.equal(sweepApi.formatCellCounter(1250, false), "1,250셀 미리보기 준비 중");
  assert.equal(sweepApi.formatCellCounter(1250, true), "1,250셀 적용 대기");

  // Zoomed canvas stage at 150% (screen rects are 1.5x layout coords)
  const stage = doc.createElement("div");
  stage.className = "canvas-stage";
  stage.style.zoom = "150%";
  doc.body.appendChild(stage);

  // DOC setup
  const docContainer = doc.createElement("div");
  docContainer.className = "doc-scroll-container";
  docContainer._rect = { left: 150, top: 150, width: 900, height: 900, right: 1050, bottom: 1050 };
  const editor = doc.createElement("div");
  editor.id = "doc-editor";
  const p0 = doc.createElement("p");
  p0.textContent = "원본 문단";
  p0.offsetWidth = 400;
  // Layout offset inside docContainer is (40, 20), layout size is (400, 30) -> screen at 150% is (+60, +30), (600, 45)
  p0._rect = { left: 210, top: 180, width: 600, height: 45, right: 810, bottom: 225 };
  editor.appendChild(p0);
  docContainer.appendChild(editor);
  stage.appendChild(docContainer);

  // SHEET setup
  const paneSheet = doc.createElement("div");
  paneSheet.id = "pane-sheet";
  const sheetWrap = doc.createElement("div");
  sheetWrap.className = "sheet-grid-wrap";
  sheetWrap._rect = { left: 150, top: 150, width: 900, height: 600, right: 1050, bottom: 750 };
  const tdB2 = doc.createElement("td");
  tdB2.dataset.cell = "B2";
  // Layout offset (100, 40), layout size (80, 24) -> screen at 150% is (+150, +60), (120, 36)
  tdB2._rect = { left: 300, top: 210, width: 120, height: 36, right: 420, bottom: 246 };
  sheetWrap.appendChild(tdB2);
  paneSheet.appendChild(sheetWrap);
  stage.appendChild(paneSheet);

  // SLIDE setup with --slide-scale: 1.5
  const paneSlide = doc.createElement("div");
  paneSlide.id = "pane-slide";
  const slideStage = doc.createElement("div");
  slideStage.id = "slide-stage-box";
  slideStage.className = "slide-stage";
  slideStage.style.setProperty("--slide-scale", "1.5");
  slideStage._rect = { left: 150, top: 150, width: 960, height: 540, right: 1110, bottom: 690 };
  const titleZone = doc.createElement("div");
  titleZone.id = "slide-title-zone";
  // Layout offset (60, 30), layout size (500, 60) -> screen at 1.5x is (+90, +45), (750, 90)
  titleZone._rect = { left: 240, top: 195, width: 750, height: 90, right: 990, bottom: 285 };
  slideStage.appendChild(titleZone);
  paneSlide.appendChild(slideStage);
  stage.appendChild(paneSlide);

  const preview = env.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__({
    document: doc,
    win,
    docBlocksOf: (ed) => ed.children,
    slideDeckState: [{ title: "제목" }],
    getActiveSlideIndex: () => 0,
    sheetDataStore: { Sheet1: { B2: { value: "10", formula: "" } } },
    getActiveSheetName: () => "Sheet1",
  });

  // Override zoom probe: our stub getBoundingClientRect ALREADY returns screen px (1.5x).
  // Ensure zoom-range reportsScreenUnits is true (or simulate standard WebKit 26.4+ behavior).
  const accepted = [];
  const rejected = [];
  const handlers = {
    onAcceptItem: (entry) => accepted.push(entry.id),
    onRejectItem: (entry) => rejected.push(entry.id),
  };

  // Single DOC change (1건) MUST show inline ✓/✕ actions AND use layout coordinates (40, 20, 400).
  const docChanges = preview.buildChanges("DOC", [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "수정 문단" }] }]);
  assert.equal(docChanges.entries.length, 1);
  preview.showOverlays("DOC", docChanges, handlers);
  const docBox = docContainer.querySelector(".eo-copilot-diff-block");
  assert.ok(docBox, "DOC overlay mounted");
  assert.equal(Number.parseFloat(docBox.style.getPropertyValue("left")), 40, "DOC left must be layout px (60 / 1.5 = 40)");
  assert.equal(Number.parseFloat(docBox.style.getPropertyValue("top")), 20, "DOC top must be layout px (30 / 1.5 = 20)");
  assert.equal(Number.parseFloat(docBox.style.getPropertyValue("width")), 400, "DOC width must be layout px (600 / 1.5 = 400)");
  assert.equal(Number.parseFloat(docBox.style.getPropertyValue("font-size")), 14, "DOC font-size must not be double-scaled by zoom");
  const acceptBtn = docBox.querySelector('button[data-copilot-item-action="accept"]');
  const rejectBtn = docBox.querySelector('button[data-copilot-item-action="reject"]');
  assert.ok(acceptBtn && rejectBtn, "single DOC change (1건) must show inline accept/reject buttons on canvas");
  assert.equal(docBox.getAttribute("aria-hidden"), null, "overlay with interactive buttons must not be aria-hidden");
  acceptBtn.click();
  rejectBtn.click();
  assert.deepEqual(accepted, ["item-0"]);
  assert.deepEqual(rejected, ["item-0"]);

  // SHEET overlay at 150% zoom must divide by 1.5.
  const sheetChanges = preview.buildChanges("SHEET", [{ op: "sheet.write", sheet: "Sheet1", cells: [{ coord: "B2", raw: "20" }] }]);
  preview.showOverlays("SHEET", sheetChanges, handlers);
  const cellBox = sheetWrap.querySelector(".eo-copilot-cell-diff");
  assert.ok(cellBox, "SHEET cell overlay mounted");
  assert.equal(Number.parseFloat(cellBox.style.getPropertyValue("left")), 100, "SHEET left must be layout px (150 / 1.5 = 100)");
  assert.equal(Number.parseFloat(cellBox.style.getPropertyValue("top")), 40, "SHEET top must be layout px (60 / 1.5 = 40)");
  assert.equal(Number.parseFloat(cellBox.style.getPropertyValue("width")), 80, "SHEET width must be layout px (120 / 1.5 = 80)");
  assert.equal(Number.parseFloat(cellBox.style.getPropertyValue("height")), 24, "SHEET height must be layout px (36 / 1.5 = 24)");

  // SLIDE overlay at 1.5x --slide-scale must divide by 1.5.
  const slideChanges = preview.buildChanges("SLIDE", [{ op: "slide.update", index: 0, title: "새 제목" }]);
  preview.showOverlays("SLIDE", slideChanges, handlers);
  const slideBox = slideStage.querySelector(".eo-copilot-slide-diff");
  assert.ok(slideBox, "SLIDE overlay mounted");
  assert.equal(Number.parseFloat(slideBox.style.getPropertyValue("left")), 60, "SLIDE left must be layout px (90 / 1.5 = 60)");
  assert.equal(Number.parseFloat(slideBox.style.getPropertyValue("top")), 30, "SLIDE top must be layout px (45 / 1.5 = 30)");
  assert.equal(Number.parseFloat(slideBox.style.getPropertyValue("width")), 500, "SLIDE width must be layout px (750 / 1.5 = 500)");
});

// ---------------------------------------------------------------------------
// 3. P0-4 Sheet Mirror LRU Eviction + Invalidations & P1-9 Unmerge Fill & Normalizers
// ---------------------------------------------------------------------------

test("P0-4 & P1-9: syncVisibleViewportFromSession evicts LRU offscreen cells, sheet.unmerge_fill unmerges & fills, and normalize_column handles dates/accounting/Korean units", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("sheet-layout.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);

  const opsApi = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
  const layout = env.__CONSORSOFFICE_SHEET_LAYOUT__;
  assert.equal(opsApi.MAX_SESSION_MIRROR_CELLS, 16384, "default session mirror LRU cap must be 16,384 cells");
  assert.equal(opsApi.VECTOR_SHEET_KINDS.has("sheet.unmerge_fill"), true);
  assert.equal(opsApi.EXTENDED_SHEET_KINDS.has("sheet.unmerge_fill"), true);

  // Bounded LRU eviction test (deterministic cap=20 so test is instant & exact)
  const lruStore = { Sheet1: Object.create(null) };
  const rowCounts = { Sheet1: 100 };
  const fakeSession = {
    async readViewport({ sheet, rowStart, rowEnd, colStart, colEnd }) {
      const cells = [];
      for (let r = rowStart; r <= rowEnd; r += 1) {
        for (let c = colStart; c <= colEnd; c += 1) {
          cells.push({ sheet, cell: env.__CONSORSOFFICE_SHEET_REFS__.refOf(r, c), raw: `v${r}_${c}`, value: `v${r}_${c}` });
        }
      }
      return { ok: true, cells };
    },
  };
  await opsApi.syncVisibleViewportFromSession({
    sheet: "Sheet1",
    sheetDataStore: lruStore,
    sheetRowCounts: rowCounts,
    store: fakeSession,
    viewportRange: { r0: 1, r1: 15, c0: 1, c1: 1 },
    overscanRows: 0,
    maxCachedCells: 20,
  });
  assert.equal(Object.keys(lruStore.Sheet1).length, 15);

  const res2 = await opsApi.syncVisibleViewportFromSession({
    sheet: "Sheet1",
    sheetDataStore: lruStore,
    sheetRowCounts: rowCounts,
    store: fakeSession,
    viewportRange: { r0: 50, r1: 64, c0: 1, c1: 1 },
    overscanRows: 0,
    maxCachedCells: 20,
  });
  assert.equal(res2.ok, true);
  assert.ok(res2.evictedCount >= 10, `expected >= 10 offscreen cells evicted, got ${res2.evictedCount}`);
  assert.ok(Object.keys(lruStore.Sheet1).length <= 20, "LRU cap must bound sheetDataStore size");
  assert.equal(lruStore.Sheet1.A50?.value, "v50_1", "visible viewport cells must remain cached");
  assert.equal(lruStore.Sheet1.A1, undefined, "oldest offscreen cells must be evicted first");

  // sheet.unmerge_fill deterministic JS fallback
  const sheetDataStore = {
    Sheet1: {
      A1: { value: "부서", formula: "" },
      A2: { value: "기획팀", formula: "" },
      B2: { value: "100", formula: "" },
      B3: { value: "200", formula: "" },
      B4: { value: "300", formula: "" },
    },
  };
  layout.addMerge("Sheet1", 2, 1, 4, 1); // A2:A4 merged
  assert.equal(layout.mergesIn("Sheet1", 1, 1, 5, 2).length, 1);
  const unmergeLocations = [];
  const unmergeRes = await opsApi.executeVectorSheetOp(
    "sheet.unmerge_fill",
    { range: "A1:B4", sheet: "Sheet1" },
    { sheetName: "Sheet1", sheetDataStore, sheetRowCounts: { Sheet1: 12 }, locations: unmergeLocations },
  );
  assert.equal(unmergeRes.changedCount, 2, "A3 and A4 filled from A2");
  assert.equal(layout.mergesIn("Sheet1", 1, 1, 5, 2).length, 0, "intersecting merge removed");
  assert.equal(sheetDataStore.Sheet1.A2.value, "기획팀");
  assert.equal(sheetDataStore.Sheet1.A3.value, "기획팀");
  assert.equal(sheetDataStore.Sheet1.A4.value, "기획팀");

  // sheet.unmerge_fill delegates to Rust runVectorOp when session active
  let delegatedOp = null;
  await opsApi.executeVectorSheetOp(
    "sheet.unmerge_fill",
    { range: "A2:A4", sheet: "Sheet1" },
    {
      sheetName: "Sheet1",
      sheetDataStore,
      sheetRowCounts: { Sheet1: 12 },
      locations: [],
      sheetStoreHelpers: {
        async runVectorOp(payload) {
          delegatedOp = payload.operation;
          return { ok: true, answer: { changedCount: 2, deltaCells: [] } };
        },
      },
    },
  );
  assert.equal(delegatedOp?.kind, "sheet.unmerge_fill", "must delegate sheet.unmerge_fill to Rust session");

  // Extended normalize_column: date_iso & number_clean
  const normStore = {
    Sheet1: {
      A1: { value: "24.12.29", formula: "" },
      A2: { value: "12/29/2026", formula: "" },
      A3: { value: "45655", formula: "" },
      A4: { value: "2026-02-30", formula: "" },
      B1: { value: "(1,200)", formula: "" },
      B2: { value: "12.5천원", formula: "" },
      B3: { value: "3.5백만원", formula: "" },
      B4: { value: "2억원", formula: "" },
      B5: { value: "(50만원)", formula: "" },
    },
  };
  const dateRes = await opsApi.executeVectorSheetOp(
    "sheet.normalize_column",
    { range: "A1:A4", normalizer: "date_iso", sheet: "Sheet1" },
    { sheetName: "Sheet1", sheetDataStore: normStore, sheetRowCounts: { Sheet1: 12 }, locations: [] },
  );
  assert.equal(normStore.Sheet1.A1.value, "2024-12-29", "short-year YY.MM.DD normalized");
  assert.equal(normStore.Sheet1.A2.value, "2026-12-29", "MM/DD/YYYY normalized");
  assert.equal(normStore.Sheet1.A3.value, "2024-12-29", "spreadsheet serial date 45655 normalized");
  assert.equal(dateRes.coercionWarnings.length, 1, "invalid calendar date 2026-02-30 warns and stays unchanged");

  await opsApi.executeVectorSheetOp(
    "sheet.normalize_column",
    { range: "B1:B5", normalizer: "number_clean", sheet: "Sheet1" },
    { sheetName: "Sheet1", sheetDataStore: normStore, sheetRowCounts: { Sheet1: 12 }, locations: [] },
  );
  assert.equal(normStore.Sheet1.B1.value, "-1200", "accounting negative (1,200)");
  assert.equal(normStore.Sheet1.B2.value, "12500", "Korean 천원 unit");
  assert.equal(normStore.Sheet1.B3.value, "3500000", "Korean 백만원 unit");
  assert.equal(normStore.Sheet1.B4.value, "200000000", "Korean 억원 unit");
  assert.equal(normStore.Sheet1.B5.value, "-500000", "accounting negative with Korean 만원 unit");

  // sheet-controller.js wires clearSessionBackedRanges on workbook open, tab switch, sort, filter, and row/col edit.
  const scSource = readText(UI("sheet-controller.js"));
  assert.match(scSource, /clearSessionBackedRanges/, "sheet-controller.js must call clearSessionBackedRanges");
  assert.match(scSource, /invalidateSessionBackedMirror/, "sheet-controller.js must expose clean invalidation hook");
});

// ---------------------------------------------------------------------------
// 4. P0-3 Control-Char Hardening, P1-8 HWP Field Preview & P2-12 Table before Diff
// ---------------------------------------------------------------------------

test("P0-3 & P1-8 & P2-12: HWP ext-ops rejects C1/FFFE/FFFF on keys & values, forwards autoScroll, previews template fields with missing warnings, and hydrates table_patch_rows before diff", async () => {
  const doc = makeDoc();
  const env = { document: doc };
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-ext-ops.js"), env);
  loadUiModule(UI("copilot-preview.js"), env);

  const bridgeCalls = [];
  const fakeHwp = {
    getStatus: () => "ready",
    usesLegacy: () => false,
    async call(method, params) {
      bridgeCalls.push({ method, params });
      if (method === "readParagraphRange") {
        return { documentGeneration: 1, totalParagraphs: 3, paragraphs: [{ index: 0, section: 0, paragraph: 0, text: "서두" }] };
      }
      if (method === "listTemplateFields") {
        return {
          documentGeneration: 1,
          fields: [
            { name: "수신", value: "기존수신처" },
            { name: "제목", value: "기존제목" },
          ],
        };
      }
      if (method === "readTableRows") {
        return {
          documentGeneration: 1,
          totalRows: 10,
          totalCols: 2,
          rows: [
            { row: 2, cells: ["항목A", "100"] },
            { row: 3, cells: ["항목B", "200"] },
          ],
        };
      }
      return { ok: true, documentGeneration: 2 };
    },
  };

  let hydratedEntries = [];
  const extOps = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document: doc,
    getHwpHost: () => fakeHwp,
    getActiveModule: () => "HWP",
    onHwpDiffHydrated: (entry) => hydratedEntries.push(entry),
  });

  // Control chars C1 (\u0085, \u009F) + \uFFFE + \uFFFF rejected on BOTH keys AND values.
  for (const bad of ["\u0085", "\u009F", "\uFFFE", "\uFFFF"]) {
    await assert.rejects(
      () => extOps.applyHwpOperations([{ op: "hwp.fill_template_fields", fields: [{ name: `key${bad}`, value: "ok" }] }]),
      /올바르지 않습니다/,
      `key containing U+${bad.charCodeAt(0).toString(16)} must be rejected`,
    );
    await assert.rejects(
      () => extOps.applyHwpOperations([{ op: "hwp.fill_template_fields", fields: [{ name: "수신", value: `val${bad}` }] }]),
      /올바르지 않습니다|제어문자/,
      `value containing U+${bad.charCodeAt(0).toString(16)} must be rejected`,
    );
  }

  // highlightHwpTarget forwards autoScroll boolean (both (idx, opts) and ({ paragraphIndex, autoScroll }) forms).
  bridgeCalls.length = 0;
  await extOps.highlightHwpTarget(4, { label: "수정 중", kind: "edit", autoScroll: true });
  await extOps.highlightHwpTarget({ paragraphIndex: 7, kind: "read", autoScroll: false });
  assert.equal(bridgeCalls[0].method, "highlightTarget");
  assert.equal(bridgeCalls[0].params.paragraphIndex, 4);
  assert.equal(bridgeCalls[0].params.autoScroll, true);
  assert.equal(bridgeCalls[1].params.paragraphIndex, 7);
  assert.equal(bridgeCalls[1].params.autoScroll, false);

  // readHwpFieldsTool calls listTemplateFields
  assert.equal(typeof extOps.readHwpFieldsTool, "function", "readHwpFieldsTool must be exported");
  const fieldsRes = await extOps.readHwpFieldsTool();
  assert.equal(fieldsRes.fields.length, 2);
  assert.equal(fieldsRes.fieldMap["수신"], "기존수신처");

  // hwp.fill_template_fields preview shows structured fields + missing-field warning
  const preview = env.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__({
    document: doc,
    docBlocksOf: () => [],
    slideDeckState: [],
    sheetDataStore: {},
    getActiveSheetName: () => "Sheet1",
    extOps,
  });
  const fieldChanges = preview.buildChanges("HWP", [{
    op: "hwp.fill_template_fields",
    fields: [
      { name: "수신", value: "행정안전부" },
      { name: "없는필드", value: "값" },
    ],
  }]);
  const fieldEntry = fieldChanges.entries[0];
  assert.ok(Array.isArray(fieldEntry.templateFields), "templateFields metadata attached");
  assert.equal(fieldEntry.templateFields[0].before, "기존수신처");
  assert.equal(fieldEntry.templateFields[0].after, "행정안전부");
  assert.deepEqual(fieldEntry.missingFields, ["없는필드"]);
  const listEl = preview.renderList(fieldChanges, () => {});
  assert.ok(listEl.querySelector(".eo-copilot-hwp-fields-table"), "structured HWP field preview table rendered");
  assert.ok(listEl.querySelector(".eo-copilot-hwp-fields-warn")?.textContent.includes("없는필드"), "missing field warning rendered");

  // doc.table_patch_rows hydrates before rows asynchronously via readHwpTableRowsTool
  hydratedEntries = [];
  const tableChanges = preview.buildChanges("HWP", [{
    op: "doc.table_patch_rows",
    index: 1,
    controlIndex: 0,
    startRow: 2,
    rows: [["항목A", "150"], ["항목B", "250"]],
  }]);
  await new Promise((r) => setTimeout(r, 0));
  const tableEntry = tableChanges.entries[0];
  assert.ok(tableEntry.before.includes("100") && tableEntry.before.includes("200"), `before rows must be hydrated: ${tableEntry.before}`);
  assert.ok(tableEntry.segments.some((s) => s.kind === "delete"), "hydrated table diff must include delete segments");
  assert.ok(tableEntry.segments.some((s) => s.kind === "insert"), "hydrated table diff must include insert segments");
  assert.ok(hydratedEntries.includes(tableEntry), "onHwpDiffHydrated callback fired");
});

// ---------------------------------------------------------------------------
// 5. P0-3 Mixed-Chain Revision Fix & P1-10 Official Korean Terms
// ---------------------------------------------------------------------------

test("P0-3 & P1-10: collapseDocBlockDeltaChain handles after-mode across snapshots, fails closed on non-collapsible mixed delete+replace chains, and uses official Korean terms", async () => {
  const doc = makeDoc();
  const env = { document: doc };
  loadUiModule(UI("copilot-revisions.js"), env);
  loadUiModule(UI("copilot-edit-mode.js"), env);
  loadUiModule(UI("copilot-audit-bar.js"), env);

  // Official Korean terms check across edit-mode & audit-bar & revisions
  const editMode = env.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
  const conflictActions = editMode.reviewActions({ state: "conflict" });
  assert.equal(conflictActions.find(([a]) => a === "merge_ai")?.[1], "함께 적용");
  const auditBar = env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__.createFormulaAuditBar({ document: doc, win: { innerWidth: 1280, innerHeight: 800 } });
  const barEl = auditBar.show({ phase: "CONFLICT_REVIEW", conflictCount: 1, changedCount: 1 });
  assert.ok(barEl.textContent.includes("함께 적용"), "audit bar conflict button must say 함께 적용");
  assert.equal(barEl.textContent.includes("AI 병합 커밋"), false, "developer term AI 병합 커밋 must be removed");
  auditBar.destroy();

  // Mixed-chain delta & after-mode snapshot fallback test
  let liveNodes = [{ t: "el", tag: "p", v: "P0" }, { t: "el", tag: "p", v: "P1" }, { t: "el", tag: "p", v: "P2" }];
  const restoreCalls = [];
  const deltaCalls = [];
  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    getActiveModule: () => "DOC",
    captureSnapshot: () => ({ doc: liveNodes.map((n) => ({ ...n })) }),
    restoreSnapshot: async (snap) => {
      restoreCalls.push(snap);
      liveNodes = snap.doc.map((n) => ({ ...n }));
    },
    applyDocBlockDelta: async (patch) => {
      deltaCalls.push(patch);
      return { ok: true, beforeBlocks: [] };
    },
  });

  // Missing revision message uses official Korean term "편집 기록" (never "리비전").
  const missing = store.inspectRevertAi("no-such-id");
  assert.equal(missing.ok, false);
  assert.equal(missing.reason.includes("리비전"), false, "must not expose developer term 리비전");
  assert.ok(missing.reason.includes("편집 기록"));

  // Record rev1 (docBlockDelta replacing index 0) + full afterSnapshot
  const rev1Before = { doc: [{ t: "el", tag: "p", v: "P0" }, { t: "el", tag: "p", v: "P1" }, { t: "el", tag: "p", v: "P2" }] };
  const rev1After = { doc: [{ t: "el", tag: "p", v: "P0-v1" }, { t: "el", tag: "p", v: "P1" }, { t: "el", tag: "p", v: "P2" }] };
  liveNodes = rev1After.doc.map((n) => ({ ...n }));
  const rev1 = store.recordAiEdit({
    module: "DOC",
    label: "1차 편집",
    beforeSnapshot: rev1Before,
    afterSnapshot: rev1After,
    docBlockDelta: {
      module: "DOC",
      beforeBlocks: [{ index: 0, node: { t: "el", tag: "p", v: "P0" } }],
      afterBlocks: [{ index: 0, node: { t: "el", tag: "p", v: "P0-v1" } }],
    },
  });

  // Record rev2 (full snapshot edit with NO docBlockDelta, e.g., human structural edit)
  const rev2After = { doc: [{ t: "el", tag: "p", v: "P0-v1" }, { t: "el", tag: "p", v: "P1-human" }, { t: "el", tag: "p", v: "P2" }] };
  liveNodes = rev2After.doc.map((n) => ({ ...n }));
  store.recordHumanEdit({
    module: "DOC",
    label: "수동 편집",
    beforeSnapshot: rev1After,
    afterSnapshot: rev2After,
  });

  // Restoring rev1 ("after" mode) across intermediate full-snapshot rev2 must succeed!
  const restoreRes = await store.restoreRevision(rev1.id);
  assert.equal(restoreRes.ok, true, "restoreRevision across intermediate full snapshot must succeed");
  assert.equal(restoreRes.revision.label.includes("리비전"), false, "restore label must not use 리비전");
  assert.equal(liveNodes[1].v, "P1", "state after rev1 restored accurately");

  // Non-collapsible mixed delete (index 0 deleted) + higher-index replace (index 2 replaced):
  // must fail closed on delta collapse and fall back to full beforeSnapshot!
  deltaCalls.length = 0;
  restoreCalls.length = 0;
  const revMixed = store.recordAiEdit({
    module: "DOC",
    label: "혼합 삭제+교체",
    beforeSnapshot: { doc: [{ t: "el", tag: "p", v: "KEEP0" }, { t: "el", tag: "p", v: "KEEP1" }, { t: "el", tag: "p", v: "KEEP2" }] },
    afterSnapshot: { doc: [{ t: "el", tag: "p", v: "KEEP1" }, { t: "el", tag: "p", v: "KEEP2-new" }] },
    docBlockDelta: {
      module: "DOC",
      beforeBlocks: [
        { index: 0, node: null },
        { index: 2, node: { t: "el", tag: "p", v: "KEEP2" } },
      ],
      afterBlocks: [
        { index: 0, node: { t: "el", tag: "p", v: "KEEP0" } },
        { index: 2, node: { t: "el", tag: "p", v: "KEEP2-new" } },
      ],
    },
  });
  const revertMixed = await store.revertAiRevision(revMixed.id);
  assert.equal(revertMixed.ok, true, "mixed non-collapsible chain must safely fall back to full snapshot");
  assert.equal(deltaCalls.length, 0, "must NOT apply unsafe index-shifting delta");
  assert.equal(restoreCalls.length, 1, "must fall back to full snapshot restore");
  assert.equal(liveNodes[0].v, "KEEP0");
});

// ---------------------------------------------------------------------------
// 6. P1-6 Context Menus & ⌥⌘K Across Modules
// ---------------------------------------------------------------------------

test("P1-6: doc-context-menu, sheet-context-menu, and copilot-inline provide Copilot recipes & SHEET/HWP quick chips", () => {
  const doc = makeDoc();
  const win = { innerWidth: 1280, innerHeight: 800, navigator: { platform: "MacIntel" }, addEventListener() {}, removeEventListener() {} };
  const env = { document: doc, win, navigator: win.navigator };
  loadUiModule(UI("doc-context-menu.js"), env);
  loadUiModule(UI("sheet-context-menu.js"), env);
  loadUiModule(UI("copilot-inline.js"), env);

  // DOC context menu
  const docMenu = doc.createElement("div");
  docMenu.id = "doc-context-menu";
  docMenu.hidden = true;
  doc.body.appendChild(docMenu);
  const docEditor = doc.createElement("div");
  docEditor.id = "doc-editor";
  const p = doc.createElement("p");
  p.textContent = "테스트";
  docEditor.appendChild(p);
  doc.body.appendChild(docEditor);

  const dispatchedEvents = [];
  doc.addEventListener("consorsoffice:copilot-context-action", (ev) => dispatchedEvents.push(ev.detail));

  const docCtx = env.__CONSORSOFFICE_CREATE_DOC_CONTEXT_MENU__({
    document: doc,
    env: win,
    getActiveModule: () => "DOC",
  });
  docCtx.onContextMenu({ target: p, clientX: 100, clientY: 100, preventDefault() {}, stopPropagation() {} });
  assert.ok(docMenu.textContent.includes("코파일럿 편집…"), "DOC context menu includes 코파일럿 편집…");
  for (const label of ["다시 쓰기", "개조식 변환", "맞춤법 수정", "요약"]) {
    assert.ok(docMenu.textContent.includes(label), `DOC context menu includes recipe ${label}`);
  }
  const outlineItem = docMenu.querySelector('[data-doc-copilot-action="official_outline"]');
  assert.ok(outlineItem, "DOC 개조식 변환 item present");
  outlineItem.click();
  assert.equal(dispatchedEvents.at(-1)?.module, "DOC");
  assert.equal(dispatchedEvents.at(-1)?.command, "official_outline");

  // SHEET context menu dynamically injects Copilot entries into #sheet-cell-menu
  const sheetMenu = doc.createElement("div");
  sheetMenu.id = "sheet-cell-menu";
  sheetMenu.hidden = true;
  doc.body.appendChild(sheetMenu);
  const sheetVp = doc.createElement("div");
  sheetVp.id = "sheet-viewport";
  doc.body.appendChild(sheetVp);

  const sheetCtx = env.__CONSORSOFFICE_CREATE_SHEET_CONTEXT_MENU__({
    document: doc,
    kit: { $: (id) => doc.getElementById(id), openDialog() {}, closeDialog() {}, note() {} },
    grid: { refOf: (r, c) => `R${r}C${c}`, parseRef: () => ({ row: 1, col: 1 }), MAX_ROWS: 100, MAX_COLS: 26 },
    sheetDataStore: { Sheet1: {} },
    getActiveSheetName: () => "Sheet1",
    getRange: () => ({ r1: 2, c1: 1, r2: 5, c2: 2 }),
    getRanges: () => [{ r1: 2, c1: 1, r2: 5, c2: 2 }],
    getSelection: () => ({ ar: 2, ac: 1 }),
    selectRange() {},
    clearExtras() {},
    commitIfEditing() {},
    focusAnchor() {},
    snapshotDomSheetCells: () => ({}),
    applyCellEdits: async () => true,
    runStructureAct: async () => {},
    editAxis: async () => {},
    runClipboardCommand: async () => {},
    openPasteSpecial: async () => {},
    openFormatDialog: async () => {},
    clearSelectionContents: async () => {},
    filter: {},
    quickSort: async () => {},
    pickList: { open: async () => {} },
    say() {},
  });
  sheetCtx.bind();
  assert.ok(sheetMenu.textContent.includes("코파일럿 편집…"), "SHEET context menu includes 코파일럿 편집…");
  for (const label of ["수식 생성", "병합셀 채우기", "열 정리", "오류 설명"]) {
    assert.ok(sheetMenu.textContent.includes(label), `SHEET context menu includes recipe ${label}`);
  }
  sheetMenu.querySelector('[data-sheet-ctx="copilot-unmerge-fill"]').click();
  assert.equal(dispatchedEvents.at(-1)?.module, "SHEET");
  assert.equal(dispatchedEvents.at(-1)?.action, "copilot-unmerge-fill");

  // copilot-inline.js enables quick selection chips on SHEET and HWP
  const inlineBar = doc.createElement("div");
  inlineBar.id = "copilot-inline-bar";
  inlineBar.hidden = true;
  const inlineInput = doc.createElement("input");
  inlineInput.id = "copilot-inline-input";
  const inlineTarget = doc.createElement("span");
  inlineTarget.id = "copilot-inline-target";
  const inlineChips = doc.createElement("div");
  inlineChips.id = "copilot-inline-chips";
  inlineBar.appendChild(inlineTarget);
  inlineBar.appendChild(inlineChips);
  inlineBar.appendChild(inlineInput);
  doc.body.appendChild(inlineBar);

  let activeMod = "SHEET";
  const runRequests = [];
  const inlineCtrl = env.__CONSORSOFFICE_COPILOT_INLINE__.createInlineController({
    document: doc,
    getActiveModule: () => activeMod,
    isModuleSupported: () => true,
    copilotActions: {
      getCommandTarget: (m) => (m === "SHEET" ? { selection: { range: "A1:C10" } } : { selection: { range: "문단 2" } }),
      getSelectionLabel: (m) => (m === "SHEET" ? "A1:C10" : "문단 2"),
    },
    selectionCommands: [{ id: "rewrite", label: "다시 쓰기" }, { id: "summarize", label: "요약" }],
    onRunRequest: (req) => runRequests.push(req),
  });

  inlineCtrl.openInline();
  assert.equal(inlineChips.hidden, false, "SHEET ⌥⌘K must show quick selection chips");
  const sheetChipLabels = inlineChips.querySelectorAll(".eo-copilot-chip-btn").map((b) => b.textContent);
  assert.ok(sheetChipLabels.includes("수식 생성") && sheetChipLabels.includes("병합셀 채우기"), `SHEET chips: ${sheetChipLabels}`);

  activeMod = "HWP";
  inlineCtrl.openInline();
  assert.equal(inlineChips.hidden, false, "HWP ⌥⌘K must show quick selection chips");
  const hwpChipLabels = inlineChips.querySelectorAll(".eo-copilot-chip-btn").map((b) => b.textContent);
  assert.ok(hwpChipLabels.includes("다시 쓰기"), `HWP chips: ${hwpChipLabels}`);
});

// ---------------------------------------------------------------------------
// 7. P1-7 Multi-File Document Mentions & P1-8 Public-Office Presets
// ---------------------------------------------------------------------------

test("P1-7 & P1-8: copilot-mentions supports multi-file document picker, 8 MiB fail-closed extractor, open-tab @문서 candidates, and copilot-instructions adds Korean public-office presets", async () => {
  const doc = makeDoc();
  const env = { document: doc };
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-mentions.js"), env);
  loadUiModule(UI("copilot-instructions.js"), env);

  const mentionsApi = env.__CONSORSOFFICE_COPILOT_MENTIONS__;
  assert.equal(mentionsApi.MAX_ATTACH_OFFICE_FILE_BYTES, 8 * 1024 * 1024);
  for (const ext of [".xlsx", ".docx", ".hwpx", ".hwp", ".pdf", ".pptx"]) {
    assert.equal(mentionsApi.ALLOWED_OFFICE_EXTS.has(ext), true, `office extension ${ext} must be allowed`);
  }

  // Fail-Closed > 8 MiB office file rejection
  const oversized = await mentionsApi.extractOfficeAttachment({
    name: "huge.xlsx",
    size: 8 * 1024 * 1024 + 1,
    arrayBuffer: async () => new ArrayBuffer(0),
  }, { invokeIpc: async () => ({ ok: true, content: "x" }) });
  assert.equal(oversized.ok, false, ">8 MiB office file must fail closed");

  // IPC extraction hook works and clips content
  const ipcCalls = [];
  const extracted = await mentionsApi.extractOfficeAttachment({
    name: "2026_예산.xlsx",
    size: 16,
    arrayBuffer: async () => new Uint8Array([80, 75, 3, 4]).buffer,
  }, {
    invokeIpc: async (cmd, payload) => {
      ipcCalls.push({ cmd, payload });
      return JSON.stringify({ status: "ok", ok: true, summary: "시트1: A1=항목, B1=금액" });
    },
  });
  assert.equal(extracted.ok, true);
  assert.equal(ipcCalls[0].cmd, "run_smart_assistant");
  const parsedIpc = JSON.parse(ipcCalls[0].payload);
  assert.equal(parsedIpc.action, "copilot_extract_attachment");
  assert.equal(parsedIpc.filename, "2026_예산.xlsx");
  assert.equal(extracted.mention.label, "2026_예산.xlsx");
  assert.ok(extracted.mention.content.includes("A1=항목"));

  // Multi-file picker sets multiple=true and includes document exts; open tabs show in @문서 candidates
  const textarea = doc.createElement("textarea");
  const menuEl = doc.createElement("div");
  menuEl.id = "copilot-mention-menu";
  menuEl.hidden = true;
  const chipRowEl = doc.createElement("div");
  doc.body.appendChild(textarea);
  doc.body.appendChild(menuEl);
  doc.body.appendChild(chipRowEl);

  const ctrl = mentionsApi.createMentionController({
    document: doc,
    textarea,
    menuEl,
    chipRowEl,
    getActiveModule: () => "DOC",
    getOpenTabs: () => [
      { id: "tab-1", title: "현재문서.docx", module: "DOC", active: true, content: "현재" },
      { id: "tab-2", title: "부서별_취합.xlsx", module: "SHEET", active: false, content: "합계: 1200" },
    ],
    invokeIpc: async () => ({ ok: true, content: "추출 요약" }),
  });

  ctrl.openFilePicker();
  const picker = doc.querySelector('input[type="file"]');
  assert.ok(picker, "dynamic file picker created");
  assert.equal(picker.multiple, true, "openFilePicker must support multiple files");
  assert.ok(picker.accept.includes(".xlsx") && picker.accept.includes(".hwpx") && picker.accept.includes(".pdf"));

  // Trigger @문서 to confirm open-tab candidate resolves
  textarea.value = "@문서";
  textarea.selectionStart = 3;
  ctrl.evaluateTrigger();
  const tabOpt = menuEl.querySelector('[data-mention-opt="ctx:tab:tab-2"]');
  assert.ok(tabOpt, "open non-active tab must appear as @문서 candidate");
  tabOpt.click();
  const attached = ctrl.getMentions();
  assert.equal(attached.some((m) => m.label === "부서별_취합.xlsx" && m.content.includes("1200")), true);

  // Public-office presets in copilot-instructions.js
  const instrApi = env.__CONSORSOFFICE_COPILOT_INSTRUCTIONS__;
  const presetMap = Object.fromEntries(instrApi.PRESETS.map((p) => [p.id, p]));
  assert.equal(presetMap.official_outline?.label, "공문서(개조식)");
  assert.equal(presetMap.draft_doc?.label, "기안문");
  assert.equal(presetMap.press_release?.label, "보도자료");
  assert.ok(instrApi.resolveInstructions({ preset: "official_outline" }).includes("개조식"));

  // syncDialog populates missing <option> elements on #copilot-instruction-preset
  const select = doc.createElement("select");
  select.id = "copilot-instruction-preset";
  const optDefault = doc.createElement("option");
  optDefault.value = "default";
  optDefault.textContent = "기본";
  select.appendChild(optDefault);
  doc.body.appendChild(select);
  const instr = instrApi.createCopilotInstructions({ document: doc });
  instr.setState({ preset: "official_outline" });
  instr.syncDialog();
  const optValues = select.children.map((o) => o.value);
  assert.ok(optValues.includes("official_outline") && optValues.includes("draft_doc") && optValues.includes("press_release"));
  assert.equal(select.value, "official_outline");
});

// ---------------------------------------------------------------------------
// 8. P2-11 Multi-Module Citation Chips & Live Expanded Plan Checklist
// ---------------------------------------------------------------------------

test("P2-11: copilot-markdown turns multi-module citations into clickable .eo-copilot-cite-chip buttons and thread-view auto-expands live plan checklist while running", () => {
  const doc = makeDoc();
  const env = { document: doc };
  env.__CONSORSOFFICE_ICONS__ = {
    setIcon(_d, el, name) { el.dataset.icon = name; },
  };
  loadUiModule(UI("copilot-markdown.js"), env);
  loadUiModule(UI("copilot-thread-view.js"), env);

  // Citation chips
  const md = env.__CONSORSOFFICE_COPILOT_MARKDOWN__;
  const container = doc.createElement("div");
  const clicked = [];
  md.renderMarkdownInto(
    doc,
    container,
    "참고: [2쪽], [문단 3], [표 1], [슬라이드 4], Sheet1!A1:B2 확인",
    { onCiteClick: (target) => clicked.push(target) },
  );
  const chips = container.querySelectorAll(".eo-copilot-cite-chip");
  assert.equal(chips.length, 5, `expected 5 citation chips, got ${chips.length}`);
  for (const chip of chips) chip.click();
  assert.deepEqual(
    clicked.map((t) => [t.kind, t.page ?? t.paragraphIndex ?? t.tableIndex ?? t.slideIndex ?? `${t.sheet}!${t.range}`]),
    [
      ["pdf_page", 2],
      ["doc_paragraph", 2],
      ["doc_table", 0],
      ["slide", 3],
      ["sheet_range", "Sheet1!A1:B2"],
    ],
  );

  // Live expanded plan checklist in thread-view
  const view = env.__CONSORSOFFICE_COPILOT_THREAD_VIEW__.createThreadView({
    document: doc,
    copilotActions: { hasUndoEntry: () => false, renderChangeList: () => doc.createElement("div") },
    editMode: { reviewActions: () => [], isDiscarded: () => false },
    mkEl: (tag, cls, txt) => {
      const el = doc.createElement(tag);
      if (cls) el.className = cls;
      if (txt !== undefined) el.textContent = txt;
      return el;
    },
    hooks: {
      isBusy: () => false,
      actionDisabled: () => false,
      isLastTurn: () => true,
      renderReply: (el, txt) => { el.textContent = txt; },
      notify() {},
      rerender() {},
      locate() {},
      undo() {},
      regenerate() {},
      review: {},
    },
  });

  const liveMsg = {
    id: "m-1",
    role: "assistant",
    pending: true,
    steps: [
      { label: "개요 분석", status: "done" },
      { label: "표 검증", status: "active" },
      { label: "요약 작성", status: "pending" },
    ],
    at: Date.now(),
  };
  const runningRow = view.renderTurn(liveMsg);
  const runningToggle = runningRow.querySelector(".eo-copilot-steps-toggle");
  const runningPanel = runningRow.querySelector(".eo-copilot-steps-panel");
  assert.equal(runningToggle.getAttribute("aria-expanded"), "true", "running stepsFold auto-opens");
  assert.equal(runningPanel.hidden, false, "running plan checklist is visible");
  const items = runningPanel.querySelectorAll(".eo-copilot-plan-checklist .eo-copilot-plan-item");
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((li) => li.dataset.stepState), ["done", "active", "pending"]);
  assert.ok(items[0].textContent.includes("완료") && items[1].textContent.includes("진행 중") && items[2].textContent.includes("대기"));

  // Upon completion, auto-collapses cleanly.
  liveMsg.pending = false;
  liveMsg.durationMs = 2000;
  liveMsg.steps = liveMsg.steps.map((s) => ({ ...s, status: "done" }));
  const doneRow = view.renderTurn(liveMsg);
  const doneToggle = doneRow.querySelector(".eo-copilot-steps-toggle");
  const donePanel = doneRow.querySelector(".eo-copilot-steps-panel");
  assert.equal(doneToggle.getAttribute("aria-expanded"), "false", "completed stepsFold auto-collapses");
  assert.equal(donePanel.hidden, true, "completed plan checklist is collapsed");
});
