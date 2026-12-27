import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { compileSelectorList, matchesSelectorList, selectorAttributeNames } from "./webui-css-selector.mjs";

const cjsRequire = createRequire(import.meta.url);
const INDEX_HTML_PATH = fileURLToPath(
  new URL("../crates/consorsoffice-app/ui/index.html", import.meta.url)
);
const INDEX_HTML_RAW = fs.readFileSync(INDEX_HTML_PATH, "utf8");
const COMPILED_MODULES = new Map();

function runCachedModule(resolvedPath) {
  let entry = COMPILED_MODULES.get(resolvedPath);
  if (!entry) {
    const code = fs.readFileSync(resolvedPath, "utf8");
    const dir = path.dirname(resolvedPath);
    const req = createRequire(resolvedPath);
    const fn = vm.compileFunction(code, ["exports", "require", "module", "__filename", "__dirname"], {
      filename: resolvedPath,
    });
    entry = { fn, req, dir };
    COMPILED_MODULES.set(resolvedPath, entry);
  }
  const modObj = { exports: {} };
  entry.fn(modObj.exports, entry.req, modObj, resolvedPath, entry.dir);
  return modObj.exports;
}
// The page loads its classic scripts in the order of its <script src> tags. Parse that order here so the
// harness runs the same modules in the same order, including scripts added to index.html later. Module
// scripts (type="module", e.g. solid-boot.js) are loaded by the shell's ESM runtime; the harness supplies
// the same Solid runtime through `loadSolidRuntime` before running the classic scripts.
const INDEX_SCRIPTS = (() => {
  const scripts = [];
  const tagRe = /<script\b([^>]*)>/gi;
  const srcRe = /\bsrc\s*=\s*"\.\/([^"]+)"/i;
  const moduleRe = /\btype\s*=\s*"module"/i;
  let match;
  while ((match = tagRe.exec(INDEX_HTML_RAW)) !== null) {
    const attrs = match[1];
    const src = srcRe.exec(attrs);
    if (!src || moduleRe.test(attrs)) continue;
    const resolvedPath = cjsRequire.resolve(path.resolve(path.dirname(INDEX_HTML_PATH), src[1]));
    scripts.push({ name: src[1], resolvedPath });
  }
  return scripts;
})();

/** Relative UI script names in the order index.html lists them (classic scripts only). */
export function listWorkspaceScriptNames() {
  return INDEX_SCRIPTS.map((script) => script.name);
}

// Test-only formula, sort and offline IPC support is spliced in right after `sheet-utils.js`: its offline
// RPC reads `__CONSORSOFFICE_SHEET_UTILS__`, and no page module before that point depends on it.
const TEST_SUPPORT_AFTER = "sheet-utils.js";
const TEST_SUPPORT_MODULES = [
  "./test-support/pii-local-scan.js",
  "./test-support/offline-formula-ast.js",
  "./test-support/offline-formula-eval.js",
  "./test-support/offline-sort.js",
  "./test-support/offline-rpc.js",
].map((relPath) => ({
  relPath,
  resolvedPath: cjsRequire.resolve(relPath),
}));

const LAZY_CHUNKS_DIR = path.resolve(path.dirname(INDEX_HTML_PATH), "chunks");
const ALLOWED_LAZY_CHUNKS = new Map([
  ["base-board", path.join(LAZY_CHUNKS_DIR, "base-board.bundle.js")],
]);

let cachedSolidRuntimePromise = null;
function loadSolidRuntime() {
  if (!cachedSolidRuntimePromise) {
    cachedSolidRuntimePromise = import("../crates/consorsoffice-app/ui/vendor/solid-js/solid.js");
  }
  return cachedSolidRuntimePromise;
}

const VOID_TAGS = new Set(["meta", "link", "input", "br", "hr", "img", "col"]);

function decodeHtmlEntities(str) {
  return String(str || "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)));
}

function camelToDataAttr(prop) {
  return "data-" + String(prop).replaceAll(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

function dataAttrToCamel(attr) {
  return attr.slice(5).replaceAll(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function createStyleProxy(el) {
  const parseStyleMap = () => {
    const map = new Map();
    const raw = el._attrs.get("style") || "";
    raw.split(";").forEach((decl) => {
      const colonIdx = decl.indexOf(":");
      if (colonIdx > 0) {
        const k = decl.slice(0, colonIdx).trim();
        const v = decl.slice(colonIdx + 1).trim();
        if (k && v) map.set(k, v);
      }
    });
    return map;
  };
  const writeStyleMap = (map) => {
    const parts = [];
    for (const [k, v] of map.entries()) {
      parts.push(`${k}: ${v}`);
    }
    if (parts.length > 0) el._attrs.set("style", parts.join("; "));
    else el._attrs.delete("style");
  };
  const toKebab = (prop) =>
    prop.startsWith("--") ? prop : prop.replaceAll(/[A-Z]/g, (m) => "-" + m.toLowerCase());
  const methods = {
    getPropertyValue(k) {
      return parseStyleMap().get(String(k)) || "";
    },
    removeProperty(k) {
      const map = parseStyleMap();
      map.delete(String(k));
      writeStyleMap(map);
    },
    setProperty(k, v) {
      const map = parseStyleMap();
      const strV = String(v ?? "").trim();
      if (strV) map.set(String(k), strV);
      else map.delete(String(k));
      writeStyleMap(map);
    },
  };
  return new Proxy(methods, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== "string") return "";
      return parseStyleMap().get(toKebab(prop)) || "";
    },
    set(target, prop, value) {
      if (typeof prop === "string" && !(prop in target)) {
        target.setProperty(toKebab(prop), value);
      }
      return true;
    },
  });
}

// What a cached query answer depends on, counted for changes inside the document only: each element keeps
// a subtree `_subEpoch` bumped on its ancestor chain when a descendant is attached or detached, each
// document keeps `_attrStructEpochs` per attribute name present on attached/detached elements, and
// `attributeEpochs` holds, per attribute name, how often an in-place attribute value changed. Simple
// compound attribute selectors (`[data-icon]`, `.cls[data-foo]`) only invalidate when one of their
// required attributes changes structurally or in place; all other selectors invalidate by root `_subEpoch`.
const attributeEpochs = new Map();
const QUERY_CACHE = new WeakMap();

const SIMPLE_ATTR_COMPOUND_RE = /^(?:[A-Za-z0-9_*-]+)?(?:\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|\[[A-Za-z0-9_:-]+(?:[~|^$*]?=(?:"[^"]*"|'[^']*'|[^\s\]]*))?\])+$/;
const ATTR_BRACKET_NAME_RE = /\[([A-Za-z0-9_:-]+)(?:[~|^$*]?=(?:"[^"]*"|'[^']*'|[^\s\]]*))?\]/g;
const SIMPLE_STRUCT_ATTRS_CACHE = new Map();

function simpleRequiredStructAttrs(sel) {
  let cached = SIMPLE_STRUCT_ATTRS_CACHE.get(sel);
  if (cached !== undefined) return cached;
  const trimmed = String(sel || "").trim();
  if (!SIMPLE_ATTR_COMPOUND_RE.test(trimmed)) {
    cached = null;
  } else {
    const attrs = [];
    ATTR_BRACKET_NAME_RE.lastIndex = 0;
    let m;
    while ((m = ATTR_BRACKET_NAME_RE.exec(trimmed)) !== null) {
      const name = m[1].toLowerCase();
      if (!attrs.includes(name)) attrs.push(name);
    }
    cached = attrs.length > 0 ? attrs : null;
  }
  if (SIMPLE_STRUCT_ATTRS_CACHE.size < 2048) SIMPLE_STRUCT_ATTRS_CACHE.set(sel, cached);
  return cached;
}

class ByIdCache {
  constructor(doc) {
    this._doc = doc;
    this._map = new Map();
  }

  add(id, el) {
    if (!id) return;
    const entry = this._map.get(id);
    if (!entry) {
      this._map.set(id, { element: el, count: 1 });
    } else {
      entry.element = null;
      entry.count += 1;
    }
  }

  delete(id, el) {
    if (!id) return;
    const entry = this._map.get(id);
    if (!entry) return;
    entry.count -= 1;
    if (entry.count <= 0) this._map.delete(id);
    else if (entry.element === el) entry.element = null;
  }

  get(id) {
    const entry = this._map.get(id);
    if (!entry) return null;
    if (entry.element) return entry.element;
    const root = this._doc.documentElement;
    if (!root) return null;
    const find = (parent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child._attrs.get("id") === id) return child;
        const inner = find(child);
        if (inner) return inner;
      }
      return null;
    };
    const found = root._attrs.get("id") === id ? root : find(root);
    if (found) {
      entry.element = found;
      return found;
    }
    this._map.delete(id);
    return null;
  }
}

/** True when `node` is the document element or lies below it. */
function isUnderDocument(node) {
  const root = node?.ownerDocument?.documentElement;
  if (!root) return false;
  for (let cur = node; cur; cur = cur._parent) {
    if (cur === root) return true;
  }
  return false;
}

function bumpAncestorsSubEpoch(start) {
  for (let cur = start; cur; cur = cur._parent) {
    cur._subEpoch += 1;
  }
}

function syncConnectedSubtree(doc, rootEl, connected, bumpEpochs) {
  const byId = doc._byId;
  const attrStructEpochs = doc._attrStructEpochs;
  const stack = [rootEl];
  while (stack.length > 0) {
    const el = stack.pop();
    const id = el._attrs.get("id");
    if (id) {
      if (connected) byId.add(id, el);
      else byId.delete(id, el);
    }
    if (bumpEpochs) {
      for (const name of el._attrs.keys()) {
        attrStructEpochs.set(name, (attrStructEpochs.get(name) ?? 0) + 1);
      }
    }
    const kids = el.childNodes;
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      if (kids[i].nodeType === 1) stack.push(kids[i]);
    }
  }
}

function isQueryEntryFresh(entry, root) {
  if (entry.structAttrs) {
    const map = root.ownerDocument._attrStructEpochs;
    for (let i = 0; i < entry.structAttrs.length; i += 1) {
      if ((map.get(entry.structAttrs[i]) ?? 0) !== entry.seenStructAttrs[i]) return false;
    }
  } else if (entry.structure !== root._subEpoch) {
    return false;
  }
  for (let i = 0; i < entry.names.length; i += 1) {
    if ((attributeEpochs.get(entry.names[i]) ?? 0) !== entry.seen[i]) return false;
  }
  return true;
}

class TrackedAttrs extends Map {
  constructor(owner) {
    super();
    this._owner = owner;
  }

  _changed(name) {
    if (isUnderDocument(this._owner)) attributeEpochs.set(name, (attributeEpochs.get(name) ?? 0) + 1);
  }

  set(name, value) {
    const hasPrev = super.has(name);
    const prev = hasPrev ? super.get(name) : undefined;
    if (!hasPrev || prev !== value) {
      if (name === "id" && isUnderDocument(this._owner)) {
        const byId = this._owner.ownerDocument._byId;
        if (prev) byId.delete(prev, this._owner);
        if (value) byId.add(value, this._owner);
      }
      this._changed(name);
    }
    return super.set(name, value);
  }

  delete(name) {
    if (super.has(name)) {
      if (name === "id" && isUnderDocument(this._owner)) {
        const prev = super.get("id");
        if (prev) this._owner.ownerDocument._byId.delete(prev, this._owner);
      }
      this._changed(name);
    }
    return super.delete(name);
  }

  clear() {
    const connected = isUnderDocument(this._owner);
    if (connected) {
      const prev = super.get("id");
      if (prev) this._owner.ownerDocument._byId.delete(prev, this._owner);
    }
    for (const name of super.keys()) this._changed(name);
    super.clear();
  }
}

class MiniNode {
  constructor(nodeType, ownerDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
    this._parent = null;
    this._subEpoch = 0;
  }

  get parentElement() {
    return this._parent;
  }

  set parentElement(next) {
    if (next === this._parent) return;
    const prev = this._parent;
    const wasConnected = this.nodeType === 1 && isUnderDocument(prev);
    const nowConnected = this.nodeType === 1 && isUnderDocument(next);
    if (wasConnected) bumpAncestorsSubEpoch(prev);
    this._parent = next;
    if (nowConnected) bumpAncestorsSubEpoch(next);
    if (this.nodeType === 1 && (wasConnected || nowConnected)) {
      const doc = this.ownerDocument;
      if (wasConnected && nowConnected) {
        syncConnectedSubtree(doc, this, false, false);
        syncConnectedSubtree(doc, this, true, true);
      } else {
        syncConnectedSubtree(doc, this, nowConnected, true);
      }
    }
  }

  get parentNode() {
    return this.parentElement;
  }

  get nextSibling() {
    const p = this.parentElement;
    return p ? (p.childNodes[p.childNodes.indexOf(this) + 1] ?? null) : null;
  }

  get previousSibling() {
    const p = this.parentElement;
    return p ? (p.childNodes[p.childNodes.indexOf(this) - 1] ?? null) : null;
  }

  remove() {
    if (this.parentElement) this.parentElement._removeChildRef(this);
  }

  before(newNode) {
    if (!this.parentElement) return;
    const p = this.parentElement;
    p._adopt(newNode);
    const idx = p.childNodes.indexOf(this);
    if (idx >= 0) p.childNodes.splice(idx, 0, newNode);
  }
}

class MiniTextNode extends MiniNode {
  constructor(text, ownerDocument) {
    super(3, ownerDocument);
    this._text = String(text ?? "");
  }

  get nodeValue() {
    return this._text;
  }

  set nodeValue(val) {
    this._text = String(val ?? "");
  }

  get data() {
    return this._text;
  }

  set data(val) {
    this._text = String(val ?? "");
  }

  get textContent() {
    return this._text;
  }

  set textContent(val) {
    this._text = String(val ?? "");
  }

  cloneNode() {
    return new MiniTextNode(this._text, this.ownerDocument);
  }

  splitText(offset) {
    const tail = new MiniTextNode(this._text.slice(offset), this.ownerDocument);
    this._text = this._text.slice(0, offset);
    const p = this.parentElement;
    if (p) {
      tail.parentElement = p;
      p.childNodes.splice(p.childNodes.indexOf(this) + 1, 0, tail);
    }
    return tail;
  }
}

// The class tokens of one `class` attribute text, shared by every element that carries the same text. Selector
// matching asks `contains` of each element of the tree for every query, so splitting the text anew each time
// dominated the harness setup. The shared sets are read-only; the mutators below copy before they change one.
const CLASS_TOKEN_SETS = new Map();
const CLASS_TOKEN_SETS_LIMIT = 4096;

function classTokens(raw) {
  let tokens = CLASS_TOKEN_SETS.get(raw);
  if (!tokens) {
    if (CLASS_TOKEN_SETS.size >= CLASS_TOKEN_SETS_LIMIT) CLASS_TOKEN_SETS.clear();
    tokens = new Set(raw.split(/\s+/).filter(Boolean));
    CLASS_TOKEN_SETS.set(raw, tokens);
  }
  return tokens;
}

class MiniClassList {
  constructor(el) {
    this._el = el;
  }

  _set() {
    return new Set(classTokens(this._el._attrs.get("class") || ""));
  }

  _write(set) {
    const joined = Array.from(set).join(" ");
    if (joined) this._el._attrs.set("class", joined);
    else this._el._attrs.delete("class");
  }

  add(...names) {
    const s = this._set();
    names.forEach((n) => s.add(n));
    this._write(s);
  }

  remove(...names) {
    const s = this._set();
    names.forEach((n) => s.delete(n));
    this._write(s);
  }

  contains(name) {
    return classTokens(this._el._attrs.get("class") || "").has(name);
  }

  toggle(name, force) {
    const s = this._set();
    const shouldAdd = force === undefined ? !s.has(name) : Boolean(force);
    if (shouldAdd) s.add(name);
    else s.delete(name);
    this._write(s);
    return shouldAdd;
  }
}

/** Error carrying the `{ status, message }` shape of a rejected desktop shell command. */
export function shellError(message) {
  return Object.assign(new Error(message), { status: "error" });
}

/** Nearest inclusive ancestor of `start` (elements only) matching `sel`, scoped to `scope`. */
function closestFrom(start, sel, scope) {
  for (let cur = start; cur?.nodeType === 1; cur = cur.parentElement) {
    if (matchesSelectorList(cur, sel, scope)) return cur;
  }
  return null;
}

/** Calls the listeners of `eventObj.type` from `start` up through its ancestors (focus/blur/mouseenter/mouseleave do not bubble). */
function dispatchFrom(start, eventObj) {
  for (let cur = start; cur; cur = cur.parentElement) {
    const fns = cur._listeners.get(eventObj.type) || [];
    for (const fn of fns) {
      fn.call(cur, eventObj);
      if (eventObj.immediateStopped) break;
    }
    if (
      eventObj.type === "focus" ||
      eventObj.type === "blur" ||
      eventObj.type === "mouseenter" ||
      eventObj.type === "mouseleave" ||
      eventObj.propagationStopped
    ) break;
  }
}

class MiniDocumentFragment extends MiniNode {
  constructor(ownerDocument) {
    super(11, ownerDocument);
    this.tagName = "#DOCUMENT-FRAGMENT";
    this.childNodes = [];
  }

  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  get firstElementChild() {
    return this.childNodes.find((n) => n.nodeType === 1) ?? null;
  }

  _adopt(node) {
    if (node.parentElement) {
      node.parentElement._removeChildRef(node);
    }
    node.parentElement = this;
    return node;
  }

  _removeChildRef(node) {
    const idx = this.childNodes.indexOf(node);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    node.parentElement = null;
  }

  appendChild(node) {
    if (node && node.nodeType === 11) {
      const moved = [...node.childNodes];
      for (const ch of moved) this.appendChild(ch);
      return node;
    }
    this.childNodes.push(this._adopt(node));
    return node;
  }

  cloneNode(deep = false) {
    const copy = new MiniDocumentFragment(this.ownerDocument);
    if (deep) {
      this.childNodes.forEach((c) => copy.appendChild(c.cloneNode(true)));
    }
    return copy;
  }

  querySelectorAll(sel) {
    const out = [];
    const visit = (node) => {
      for (const ch of node.childNodes) {
        if (ch.nodeType === 1) {
          if (matchesSelectorList(ch, sel, this)) out.push(ch);
          visit(ch);
        }
      }
    };
    visit(this);
    return out;
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

class MiniElement extends MiniNode {
  constructor(tagName, ownerDocument) {
    super(1, ownerDocument);
    this.tagName = String(tagName || "DIV").toUpperCase();
    this._attrs = new TrackedAttrs(this);
    this.childNodes = [];
    if (this.tagName === "TEMPLATE") {
      this.content = new MiniDocumentFragment(ownerDocument);
    }
    this._listeners = new Map();
    this.style = createStyleProxy(this);
    this.classList = new MiniClassList(this);
    this.open = false;
    this._explicitValue = undefined;
    this.dataset = new Proxy(
      {},
      {
        get: (_, prop) => {
          if (typeof prop !== "string") return undefined;
          return this._attrs.get(camelToDataAttr(prop));
        },
        set: (_, prop, value) => {
          if (typeof prop === "string") {
            this._attrs.set(camelToDataAttr(prop), String(value));
          }
          return true;
        },
        deleteProperty: (_, prop) => {
          if (typeof prop === "string") {
            this._attrs.delete(camelToDataAttr(prop));
          }
          return true;
        },
        has: (_, prop) => {
          if (typeof prop !== "string") return false;
          return this._attrs.has(camelToDataAttr(prop));
        },
        ownKeys: () =>
          Array.from(this._attrs.keys())
            .filter((k) => k.startsWith("data-"))
            .map(dataAttrToCamel),
        getOwnPropertyDescriptor: (_, prop) => {
          if (typeof prop === "string" && this._attrs.has(camelToDataAttr(prop))) {
            return {
              enumerable: true,
              configurable: true,
              value: this._attrs.get(camelToDataAttr(prop)),
            };
          }
          return undefined;
        },
      }
    );
  }

  get id() {
    return this._attrs.get("id") || "";
  }

  set id(v) {
    if (v) this._attrs.set("id", String(v));
    else this._attrs.delete("id");
  }

  get className() {
    return this._attrs.get("class") || "";
  }

  set className(v) {
    if (v) this._attrs.set("class", String(v));
    else this._attrs.delete("class");
  }

  get hidden() {
    return this._attrs.has("hidden");
  }

  set hidden(v) {
    if (v) this._attrs.set("hidden", "");
    else this._attrs.delete("hidden");
  }

  get disabled() {
    return this._attrs.has("disabled");
  }

  set disabled(v) {
    if (v) this._attrs.set("disabled", "");
    else this._attrs.delete("disabled");
  }

  getAttribute(name) {
    const k = String(name || "").toLowerCase();
    return this._attrs.has(k) ? this._attrs.get(k) : null;
  }

  hasAttribute(name) {
    return this._attrs.has(String(name || "").toLowerCase());
  }

  removeAttribute(name) {
    this._attrs.delete(String(name || "").toLowerCase());
  }

  setAttribute(name, value) {
    this._attrs.set(String(name || "").toLowerCase(), String(value ?? ""));
  }

  // Table cell spans reflect their attributes like the real DOM (default 1).
  get colSpan() {
    return Math.max(1, Math.trunc(Number(this._attrs.get("colspan"))) || 1);
  }

  set colSpan(v) {
    this._attrs.set("colspan", String(v));
  }

  get rowSpan() {
    return Math.max(1, Math.trunc(Number(this._attrs.get("rowspan"))) || 1);
  }

  set rowSpan(v) {
    this._attrs.set("rowspan", String(v));
  }

  get value() {
    if (this._explicitValue !== undefined) return this._explicitValue;
    if (this.tagName === "SELECT") {
      const options = this.querySelectorAll("option");
      const sel = options.find((o) => o._attrs.has("selected")) || options[0];
      return sel ? (sel._attrs.get("value") ?? sel.textContent.trim()) : "";
    }
    return this._attrs.get("value") ?? "";
  }

  set value(v) {
    this._explicitValue = String(v ?? "");
  }

  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get cells() {
    return this.children.filter((c) => c.tagName === "TD" || c.tagName === "TH");
  }

  get textContent() {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val) {
    this.childNodes.forEach((c) => {
      c.parentElement = null;
    });
    const s = String(val ?? "");
    this.childNodes = s.length > 0 ? [this._adopt(new MiniTextNode(s, this.ownerDocument))] : [];
  }

  get innerHTML() {
    return serializeNodesToHtml(this.childNodes);
  }

  set innerHTML(html) {
    this.childNodes.forEach((c) => {
      c.parentElement = null;
    });
    this.childNodes = [];
    const parsed = parseHtmlFragment(String(html ?? ""), this.ownerDocument);
    parsed.forEach((n) => this.appendChild(n));
  }

  _adopt(node) {
    if (node.parentElement) {
      node.parentElement._removeChildRef(node);
    }
    node.parentElement = this;
    return node;
  }

  _removeChildRef(node) {
    const idx = this.childNodes.indexOf(node);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    node.parentElement = null;
  }

  appendChild(node) {
    if (node && node.nodeType === 11) {
      const moved = [...node.childNodes];
      for (const ch of moved) this.appendChild(ch);
      return node;
    }
    this.childNodes.push(this._adopt(node));
    return node;
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  get firstElementChild() {
    return this.childNodes.find((n) => n.nodeType === 1) ?? null;
  }

  get lastChild() {
    return this.childNodes.at(-1) ?? null;
  }

  insertBefore(newNode, refNode) {
    if (newNode && newNode.nodeType === 11) {
      const moved = [...newNode.childNodes];
      for (const ch of moved) this.insertBefore(ch, refNode);
      return newNode;
    }
    if (!refNode) return this.appendChild(newNode);
    newNode.parentElement?._removeChildRef(newNode);
    newNode.parentElement = this;
    this.childNodes.splice(this.childNodes.indexOf(refNode), 0, newNode);
    return newNode;
  }

  removeChild(node) {
    this._removeChildRef(node);
    return node;
  }

  replaceChildren(...nodes) {
    this.childNodes.forEach((c) => {
      c.parentElement = null;
    });
    this.childNodes = [];
    nodes.forEach((n) => {
      const child = typeof n === "string" ? new MiniTextNode(n, this.ownerDocument) : n;
      this.appendChild(child);
    });
  }

  remove() {
    if (this.parentElement) {
      this.parentElement._removeChildRef(this);
    }
  }

  replaceWith(...nodes) {
    const parent = this.parentElement;
    if (!parent) return;
    for (const n of nodes) {
      const child = typeof n === "string" ? new MiniTextNode(n, this.ownerDocument) : n;
      parent.insertBefore(child, this);
    }
    parent._removeChildRef(this);
  }

  cloneNode(deep = false) {
    const copy = new MiniElement(this.tagName, this.ownerDocument);
    for (const [k, v] of this._attrs.entries()) {
      copy._attrs.set(k, v);
    }
    copy._explicitValue = this._explicitValue;
    if (deep) {
      this.childNodes.forEach((c) => copy.appendChild(c.cloneNode(true)));
      if (this.tagName === "TEMPLATE" && this.content && copy.content) {
        this.content.childNodes.forEach((c) => copy.content.appendChild(c.cloneNode(true)));
      }
    }
    return copy;
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  compareDocumentPosition(other) {
    if (this === other) return 0;
    let root = this;
    while (root.parentNode) root = root.parentNode;
    let otherRoot = other;
    while (otherRoot?.parentNode) otherRoot = otherRoot.parentNode;
    if (root !== otherRoot) return 1;
    if (this.contains(other)) return 16 | 4;
    if (other.contains(this)) return 8 | 2;
    const order = [];
    const walk = (node) => {
      order.push(node);
      for (const child of node.childNodes || []) walk(child);
    };
    walk(root);
    const mine = order.indexOf(this);
    const theirs = order.indexOf(other);
    return mine < theirs ? 4 : 2;
  }

  matches(sel) {
    return matchesSelectorList(this, sel, this);
  }

  closest(sel) {
    return closestFrom(this, sel, this);
  }

  // The page asks the same few selectors again and again while the tree stays as it is, so the matches of a
  // selector are kept per root until the subtree epoch or an attribute the selector reads changes (see
  // `_subEpoch` and `attributeEpochs`). A root outside the document has no entry (its changes are not counted).
  _queryEntry(sel) {
    if (!isUnderDocument(this)) return null;
    let entries = QUERY_CACHE.get(this);
    if (!entries) {
      entries = new Map();
      QUERY_CACHE.set(this, entries);
    }
    let entry = entries.get(sel);
    if (entry && isQueryEntryFresh(entry, this)) return entry;
    const names = selectorAttributeNames(sel);
    const structAttrs = simpleRequiredStructAttrs(sel);
    const attrStructMap = this.ownerDocument._attrStructEpochs;
    entry = {
      structure: this._subEpoch,
      structAttrs,
      seenStructAttrs: structAttrs ? structAttrs.map((a) => attrStructMap.get(a) ?? 0) : null,
      names,
      seen: names.map((name) => attributeEpochs.get(name) ?? 0),
      all: null,
      first: undefined,
    };
    entries.set(sel, entry);
    return entry;
  }

  // The caller gets its own array.
  querySelectorAll(sel) {
    const entry = this._queryEntry(sel);
    if (!entry) return this._collectMatches(sel);
    entry.all ??= this._collectMatches(sel);
    return entry.all.slice();
  }

  _collectMatches(sel) {
    const out = [];
    const matches = compileSelectorList(sel, this);
    const walk = (parent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType === 1) {
          if (matches(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  // First match in document order; a list that is already known gives it at once, otherwise the walk stops
  // at the first match instead of listing the whole tree.
  querySelector(sel) {
    const entry = this._queryEntry(sel);
    if (entry?.all) return entry.all[0] ?? null;
    if (entry && entry.first !== undefined) return entry.first;
    const matches = compileSelectorList(sel, this);
    const find = (parent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType !== 1) continue;
        if (matches(child)) return child;
        const inner = find(child);
        if (inner) return inner;
      }
      return null;
    };
    const first = find(this);
    if (entry) entry.first = first;
    return first;
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.set(type, (this._listeners.get(type) || []).filter((f) => f !== fn));
  }

  dispatchEvent(ev) {
    const eventObj = {
      type: ev.type,
      target: ev.target || this,
      relatedTarget: ev.relatedTarget ?? null,
      key: ev.key || "",
      code: ev.code || "",
      keyCode: ev.keyCode ?? 0,
      which: ev.which ?? ev.keyCode ?? 0,
      metaKey: Boolean(ev.metaKey),
      ctrlKey: Boolean(ev.ctrlKey),
      shiftKey: Boolean(ev.shiftKey),
      altKey: Boolean(ev.altKey),
      isComposing: Boolean(ev.isComposing),
      dataTransfer: ev.dataTransfer,
      clipboardData: ev.clipboardData,
      button: ev.button ?? 0,
      detail: ev.detail ?? 0,
      inputType: ev.inputType || "",
      data: ev.data ?? null,
      clientX: ev.clientX ?? 0,
      clientY: ev.clientY ?? 0,
      pointerId: ev.pointerId ?? 1,
      isPrimary: ev.isPrimary ?? true,
      timeStamp: ev.timeStamp ?? 0,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      stopImmediatePropagation() {
        this.propagationStopped = true;
        this.immediateStopped = true;
      },
    };
    dispatchFrom(this, eventObj);
    return !eventObj.defaultPrevented;
  }

  focus() {
    const doc = this.ownerDocument;
    if (doc.activeElement === this) {
      return;
    }
    if (doc.activeElement && doc.activeElement !== doc.body) {
      doc.activeElement.blur();
    }
    doc.activeElement = this;
    this.dispatchEvent({ type: "focus", target: this });
  }

  blur() {
    const doc = this.ownerDocument;
    if (doc.activeElement !== this) {
      return;
    }
    doc.activeElement = doc.body || null;
    this.dispatchEvent({ type: "blur", target: this });
  }

  click() {
    this.dispatchEvent({ type: "click", target: this });
  }

  showModal() {
    this.open = true;
  }

  show() {
    this.open = true;
  }

  select() {}

  close() {
    this.open = false;
    const doc = this.ownerDocument;
    for (let cur = doc?.activeElement; cur; cur = cur.parentNode || cur.parentElement) {
      if (cur === this) { doc.activeElement.blur(); break; }
    }
  }

  scrollIntoView() {
    /* layout-free harness: nothing to scroll */
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 640, height: 360 };
  }
}

function escapeHtmlText(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtmlAttr(str) {
  return escapeHtmlText(str).replaceAll('"', "&quot;");
}

function serializeNodesToHtml(nodes) {
  return nodes
    .map((n) => {
      if (n.nodeType === 3) {
        return escapeHtmlText(n.textContent);
      }
      const tag = n.tagName.toLowerCase();
      const attrParts = [];
      for (const [k, v] of n._attrs.entries()) {
        attrParts.push(v === "" ? k : `${k}="${escapeHtmlAttr(v)}"`);
      }
      const open = attrParts.length > 0 ? `<${tag} ${attrParts.join(" ")}>` : `<${tag}>`;
      if (VOID_TAGS.has(tag)) return open;
      const bodyNodes = tag === "template" && n.content ? n.content.childNodes : n.childNodes;
      return `${open}${serializeNodesToHtml(bodyNodes)}</${tag}>`;
    })
    .join("");
}

function parseAttributesInto(attrText, el) {
  const attrRe = /([A-Za-z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = attrRe.exec(attrText)) !== null) {
    const name = m[1].toLowerCase();
    const val = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? "");
    el._attrs.set(name, val);
  }
}

function popToClosedTag(stack, closeTagUpper) {
  for (let i = stack.length - 1; i >= 1; i--) {
    if (stack[i].tagName === closeTagUpper) {
      stack.length = i;
      return;
    }
  }
}

function pushOpenedTag(stack, match, ownerDocument) {
  const tagLower = match[2].toLowerCase();
  const el = new MiniElement(tagLower, ownerDocument);
  parseAttributesInto(match[3] || "", el);
  stack.at(-1).appendChild(el);
  if (!VOID_TAGS.has(tagLower) && match[4] !== "/") {
    if (tagLower === "template") {
      stack.push({ tagName: "TEMPLATE", appendChild: (n) => el.content.appendChild(n) });
    } else {
      stack.push(el);
    }
  }
}

function parseHtmlFragment(html, ownerDocument) {
  const root = {
    childNodes: [],
    _adopt: (n) => n,
    appendChild(n) {
      this.childNodes.push(n);
    },
  };
  const stack = [root];
  const tagRe =
    /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([A-Za-z0-9-]+)\s*>|<([A-Za-z0-9-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)(\/?)>/gi;
  let lastIdx = 0;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m.index > lastIdx) {
      const txt = decodeHtmlEntities(html.slice(lastIdx, m.index));
      stack.at(-1).appendChild(new MiniTextNode(txt, ownerDocument));
    }
    lastIdx = tagRe.lastIndex;
    if (m[1]) {
      popToClosedTag(stack, m[1].toUpperCase());
    } else if (m[2]) {
      pushOpenedTag(stack, m, ownerDocument);
    }
  }
  if (lastIdx < html.length) {
    const tailTxt = decodeHtmlEntities(html.slice(lastIdx));
    stack.at(-1).appendChild(new MiniTextNode(tailTxt, ownerDocument));
  }
  return root.childNodes;
}

// The initial page markup is parsed once into a descriptor tree; each later harness builds its own node
// tree from that snapshot instead of scanning and decoding the HTML again.
let cachedInitialDocumentTemplate = null;

function snapshotDomNode(node) {
  if (node.nodeType === 3) {
    return { nodeType: 3, text: node._text };
  }
  const snapshot = {
    nodeType: 1,
    tagName: node.tagName,
    attrs: Array.from(node._attrs.entries()),
    explicitValue: node._explicitValue,
    children: node.childNodes.map(snapshotDomNode),
  };
  if (node.tagName === "TEMPLATE" && node.content) {
    snapshot.content = node.content.childNodes.map(snapshotDomNode);
  }
  return snapshot;
}

function buildDomNode(snapshot, ownerDocument) {
  if (snapshot.nodeType === 3) {
    return new MiniTextNode(snapshot.text, ownerDocument);
  }
  const el = new MiniElement(snapshot.tagName, ownerDocument);
  for (const [name, value] of snapshot.attrs) el._attrs.set(name, value);
  el._explicitValue = snapshot.explicitValue;
  const children = snapshot.children.map((child) => buildDomNode(child, ownerDocument));
  for (const child of children) child._parent = el;
  el.childNodes = children;
  if (snapshot.content) {
    const contentChildren = snapshot.content.map((child) => buildDomNode(child, ownerDocument));
    for (const child of contentChildren) child._parent = el.content;
    el.content.childNodes = contentChildren;
  }
  return el;
}

function createInitialDocument(options) {
  if (options.transformHtml) {
    return new MiniDocument(options.transformHtml(INDEX_HTML_RAW));
  }
  if (!cachedInitialDocumentTemplate) {
    const document = new MiniDocument(INDEX_HTML_RAW);
    cachedInitialDocumentTemplate = snapshotDomNode(document.documentElement);
    return document;
  }
  return new MiniDocument(null, cachedInitialDocumentTemplate);
}

class MiniDocument {
  activeElement = null;

  constructor(htmlSource, templateSnapshot = null) {
    this._listeners = new Map();
    this._byId = new ByIdCache(this);
    this._attrStructEpochs = new Map();
    this.documentElement = null;
    if (templateSnapshot) {
      this.documentElement = buildDomNode(templateSnapshot, this);
    } else {
      const nodes = parseHtmlFragment(htmlSource, this);
      this.documentElement =
        nodes.find((n) => n.nodeType === 1 && n.tagName === "HTML") ||
        new MiniElement("html", this);
    }
    syncConnectedSubtree(this, this.documentElement, true, false);
    this.body =
      this.documentElement.querySelector("body") || new MiniElement("body", this);
    this.activeElement = this.body;
  }

  createElement(tag) {
    return new MiniElement(tag, this);
  }

  createElementNS(_namespace, tag) {
    return new MiniElement(tag, this);
  }

  createTextNode(text) {
    return new MiniTextNode(text, this);
  }

  createDocumentFragment() {
    return new MiniDocumentFragment(this);
  }

  createRange() {
    return {
      startContainer: null,
      startOffset: 0,
      endContainer: null,
      endOffset: 0,
      setStart(node, offset) {
        this.startContainer = node;
        this.startOffset = offset;
      },
      setEnd(node, offset) {
        this.endContainer = node;
        this.endOffset = offset;
      },
      get collapsed() {
        return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
      },
    };
  }

  getElementById(id) {
    const key = String(id ?? "");
    if (!key) return null;
    return this._byId.get(key);
  }

  querySelector(sel) {
    return this.documentElement.querySelector(sel);
  }

  querySelectorAll(sel) {
    return this.documentElement.querySelectorAll(sel);
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.set(type, (this._listeners.get(type) || []).filter((f) => f !== fn));
  }

  dispatchEvent(ev) {
    const fns = [...(this._listeners.get(ev.type) || [])];
    for (const fn of fns) {
      fn(ev);
    }
  }
}

export async function flushAsyncTurns(count = 6) {
  for (let i = 0; i < count; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Desktop shell stub. `tauriInternals` installs a raw `__TAURI_INTERNALS__` object (bridge tests);
// `tauriInvoke(command, { payload })` is a per-engine-command convenience handler that is routed
// through the shell's single `ipc_dispatch` command exactly like the real WebView bridge.
// Token and header of the shell's command check (`shell_caller.rs`): the stub shell refuses a
// call that does not carry the window's token, like the real one.
export const SHELL_TOKEN = "test-shell-token-0123456789abcdef";
export const SHELL_TOKEN_HEADER = "x-consorsoffice-shell";
export function requireShellToken(options) {
  if (options?.headers?.[SHELL_TOKEN_HEADER] !== SHELL_TOKEN) {
    throw shellError("이 호출은 셸 창의 문서에서 온 요청이 아니어서 거부했습니다.");
  }
}

function resolveShellInternals(options) {
  if (options.tauriInternals) return options.tauriInternals;
  if (!options.tauriInvoke && !options.shellCommands) return undefined;
  return {
    invoke: async (shellCommand, args = {}, callOptions) => {
      requireShellToken(callOptions);
      if (options.shellCommands && typeof options.shellCommands[shellCommand] === "function") {
        return options.shellCommands[shellCommand](args);
      }
      if (shellCommand !== "ipc_dispatch" || !options.tauriInvoke) {
        throw shellError("등록되지 않은 데스크톱 셸 명령: " + shellCommand);
      }
      return options.tauriInvoke(args.command, { payload: args.payload });
    },
  };
}

export async function createWorkspaceHarness(options = {}) {
  const document = createInitialDocument(options);
  const windowListeners = new Map();
  const downloads = [];
  const revokedUrls = [];
  let nextTimerId = 1;
  let nextTimerSeq = 1;
  let virtualNowMs = 0;
  const cancelledTimers = new Set();
  const delayedTimers = new Map();
  const NativeURL = globalThis.URL;

  const urlShim = Object.assign(
    function URLShim(...args) {
      return new NativeURL(...args);
    },
    {
      createObjectURL: () => "blob:consorsoffice-test",
      revokeObjectURL: (url) => {
        revokedUrls.push(url);
      },
    }
  );

  let defaultProtocol = "app:";
  if (options.protocol) {
    defaultProtocol = options.protocol;
  } else if (options.httpFetch) {
    defaultProtocol = "http:";
  } else if (options.disconnectedHost) {
    defaultProtocol = "file:";
  }

  const hostEnv = {
    document,
    navigator: { platform: options.platform || "Win32", clipboard: options.clipboard },
    localStorage: options.localStorage,
    confirm: options.confirm,
    location: { protocol: defaultProtocol },
    fetch: options.httpFetch || undefined,
    atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
    btoa: (bin) => Buffer.from(bin, "binary").toString("base64"),
    URL: urlShim,
    Blob: globalThis.Blob,
    matchMedia: options.matchMedia,
    setTimeout: (fn, delay = 0) => {
      const id = nextTimerId;
      nextTimerId += 1;
      const seq = nextTimerSeq;
      nextTimerSeq += 1;
      const delayMs = Math.max(0, Number(delay) || 0);
      delayedTimers.set(id, { seq, fn, dueAt: virtualNowMs + delayMs });
      if (delayMs === 0) {
        setImmediate(() => {
          if (delayedTimers.has(id) && !cancelledTimers.has(id)) {
            delayedTimers.delete(id);
            fn();
          }
        });
      }
      return id;
    },
    clearTimeout: (id) => {
      cancelledTimers.add(id);
      delayedTimers.delete(id);
    },
    getSelection: () => options.selection || null,
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const fns = windowListeners.get(type) || [];
      const idx = fns.indexOf(fn);
      if (idx >= 0) fns.splice(idx, 1);
    },
    __TAURI_INTERNALS__: resolveShellInternals(options),
    ...(options.shellToken === null ? {} : { __CONSORSOFFICE_SHELL_TOKEN__: options.shellToken ?? SHELL_TOKEN }),
  };
  if (options.search !== undefined) hostEnv.location.search = options.search;
  if (options.open) hostEnv.open = options.open;
  if (options.close) hostEnv.close = options.close;
  if (options.sessionStorage) hostEnv.sessionStorage = options.sessionStorage;
  document.defaultView = hostEnv;

  Object.assign(hostEnv, options.hostEnvExtras || {});

  let offlineHandlers = null;
  function getDefaultOfflineHandlers() {
    if (!offlineHandlers) {
      const cat = hostEnv.__CONSORSOFFICE_RIBBON_CATALOG__;
      offlineHandlers = hostEnv.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
        getActiveModule: () => {
          const activeBtn = document.querySelector(".nav-btn.active, .tab-item.active");
          return activeBtn?.dataset?.module || "DOC";
        },
        ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
        ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
        contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
        moduleSpecs: cat.MODULE_SPECS,
        localRibbonState: cat.createDefaultRibbonState(),
      });
    }
    return offlineHandlers;
  }

  const origCreateElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = origCreateElement(tag);
    if (String(tag).toLowerCase() === "a") {
      el.click = () => {
        downloads.push({ href: el.href, download: el.download });
      };
    }
    return el;
  };

  const modulesToLoad = [];
  let supportAdded = false;
  for (const script of INDEX_SCRIPTS) {
    modulesToLoad.push(script);
    if (!supportAdded && !options.disconnectedHost && script.name === TEST_SUPPORT_AFTER) {
      modulesToLoad.push(...TEST_SUPPORT_MODULES);
      supportAdded = true;
    }
  }
  if (!supportAdded && !options.disconnectedHost) {
    modulesToLoad.push(...TEST_SUPPORT_MODULES);
  }

  if (!options.disconnectedHost && !options.tauriInvoke && !options.tauriInternals && !options.httpFetch) {
    hostEnv.__CONSORSOFFICE_TEST_IPC__ =
      options.testIpc ||
      (async (command, payload) => {
        const handlers = getDefaultOfflineHandlers();
        const fn = handlers[command];
        if (typeof fn !== "function") {
          throw new TypeError("알 수 없는 IPC 명령: " + command);
        }
        return await fn(payload);
      });
  }

  hostEnv.__CONSORSOFFICE_SOLID__ = await loadSolidRuntime();

  const loadedLazyChunks = new Set();
  hostEnv.__CONSORSOFFICE_ENSURE_LAZY_CHUNK__ = (chunkId) => {
    const key = String(chunkId || "");
    if (loadedLazyChunks.has(key)) return true;
    const bundlePath = ALLOWED_LAZY_CHUNKS.get(key);
    if (!bundlePath) {
      throw new Error("Unknown lazy UI chunk: " + key);
    }
    const prevHostEnv = globalThis.__CONSORSOFFICE_HOST_ENV__;
    globalThis.__CONSORSOFFICE_HOST_ENV__ = hostEnv;
    try {
      runCachedModule(bundlePath);
      loadedLazyChunks.add(key);
    } finally {
      if (prevHostEnv === undefined) delete globalThis.__CONSORSOFFICE_HOST_ENV__;
      else globalThis.__CONSORSOFFICE_HOST_ENV__ = prevHostEnv;
    }
    return true;
  };
  hostEnv.__CONSORSOFFICE_LOADED_LAZY_CHUNKS__ = loadedLazyChunks;

  globalThis.__CONSORSOFFICE_HOST_ENV__ = hostEnv;
  try {
    for (const mod of modulesToLoad) {
      runCachedModule(mod.resolvedPath);
    }
  } finally {
    delete globalThis.__CONSORSOFFICE_HOST_ENV__;
  }

  const sandbox = {
    setTimeout: hostEnv.setTimeout,
    clearTimeout: hostEnv.clearTimeout,
    __CONSORSOFFICE__: hostEnv.__CONSORSOFFICE__,
    __CONSORSOFFICE_FORMULA_AST__: hostEnv.__CONSORSOFFICE_FORMULA_AST__,
    __CONSORSOFFICE_OFFLINE_FORMULA_EVAL__: hostEnv.__CONSORSOFFICE_OFFLINE_FORMULA_EVAL__,
    __CONSORSOFFICE_SHEET_UTILS__: hostEnv.__CONSORSOFFICE_SHEET_UTILS__,
    __CONSORSOFFICE_CREATE_OFFLINE_RPC__: hostEnv.__CONSORSOFFICE_CREATE_OFFLINE_RPC__,
    __CONSORSOFFICE_CREATE_SHEET_STORE__: hostEnv.__CONSORSOFFICE_CREATE_SHEET_STORE__,
    __CONSORSOFFICE_RIBBON_CATALOG__: hostEnv.__CONSORSOFFICE_RIBBON_CATALOG__,
    __CONSORSOFFICE_INVOKE_BACKEND__: hostEnv.__CONSORSOFFICE_INVOKE_BACKEND__,
    __CONSORSOFFICE_DESKTOP_BRIDGE__: hostEnv.__CONSORSOFFICE_DESKTOP_BRIDGE__,
    __CONSORSOFFICE_WORKSPACE_API__: hostEnv.__CONSORSOFFICE_WORKSPACE_API__,
    __CONSORSOFFICE_FILE_OPEN_UTILS__: hostEnv.__CONSORSOFFICE_FILE_OPEN_UTILS__,
    __CONSORSOFFICE_DOC_RUNS__: hostEnv.__CONSORSOFFICE_DOC_RUNS__,
    __CONSORSOFFICE_COPILOT_CATALOG__: hostEnv.__CONSORSOFFICE_COPILOT_CATALOG__,
    dispatchWindowKeydown: (ev) => {
      const eventObj = {
        type: "keydown",
        key: ev.key,
        code: ev.code || "",
        target: ev.target || document.activeElement,
        metaKey: Boolean(ev.metaKey),
        ctrlKey: Boolean(ev.ctrlKey),
        altKey: Boolean(ev.altKey),
        shiftKey: Boolean(ev.shiftKey),
        isComposing: Boolean(ev.isComposing),
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const fn of windowListeners.get("keydown") || []) {
        fn(eventObj);
      }
      return eventObj;
    },
    getWindowListenerCount: (type) => (windowListeners.get(type) || []).length,
    dispatchWindowEvent: (type, init = {}) => {
      const eventObj = {
        ...init,
        type,
        returnValue: undefined,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const fn of [...(windowListeners.get(type) || [])]) {
        const ret = fn(eventObj);
        if (typeof ret === "string") eventObj.returnValue = ret;
      }
      return eventObj;
    },
  };

  document.dispatchEvent({ type: "DOMContentLoaded" });
  await flushAsyncTurns();

  function userClick(el) {
    if (!el) return;
    const focusable =
      el.closest('button, input, select, textarea, a, [contenteditable="true"], [tabindex]') ||
      null;
    moveFocusForClick(document, focusable);
    el.click();
  }

  function advanceTimers(ms = 2000) {
    const targetMs = virtualNowMs + Math.max(0, Number(ms) || 0);
    while (true) {
      const next = pickNextDueTimer(delayedTimers, cancelledTimers, targetMs);
      if (!next) break;
      delayedTimers.delete(next.id);
      virtualNowMs = next.entry.dueAt;
      if (!cancelledTimers.has(next.id)) {
        next.entry.fn();
      }
    }
    virtualNowMs = targetMs;
  }

  return { document, sandbox, downloads, revokedUrls, userClick, advanceTimers, host: hostEnv };
}

function moveFocusForClick(document, focusable) {
  const active = document.activeElement;
  if (active && active !== document.body && active !== focusable) {
    active.blur();
  }
  if (focusable && document.activeElement !== focusable) {
    focusable.focus();
  }
}

// Earliest due (then lowest sequence) pending timer at or before targetMs; purges cancelled ones.
function pickNextDueTimer(delayedTimers, cancelledTimers, targetMs) {
  let best = null;
  for (const [id, entry] of delayedTimers.entries()) {
    if (cancelledTimers.has(id)) {
      delayedTimers.delete(id);
      continue;
    }
    if (entry.dueAt > targetMs) continue;
    const earlier =
      !best ||
      entry.dueAt < best.entry.dueAt ||
      (entry.dueAt === best.entry.dueAt && entry.seq < best.entry.seq);
    if (earlier) best = { id, entry };
  }
  return best;
}

export async function createWebUiDom(options = {}) {
  return createWorkspaceHarness(options);
}
