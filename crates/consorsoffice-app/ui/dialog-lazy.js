(function (host) {
  "use strict";

  // Lazy <dialog><template> hydration registry (R2-P0-08).
  // Keeps dormant dialog subtrees inside native inert <template> elements until first demand,
  // then moves the pre-parsed DocumentFragment into <dialog> in O(1), runs scoped widget and
  // chrome enhancers on that dialog alone, and invokes deferred per-dialog bind callbacks.

  const STATE_BY_DOC = new WeakMap();
  const IDENT_CHAR_RE = /[A-Za-z0-9_-]/;
  const WRAPPED_DIALOG_METHODS = Object.freeze(["showModal", "show", "querySelector", "querySelectorAll"]);

  function findLazyTemplate(dlg) {
    if (!dlg || !dlg.childNodes) return null;
    for (let i = 0; i < dlg.childNodes.length; i += 1) {
      const ch = dlg.childNodes[i];
      if (ch && ch.nodeType === 1 && String(ch.tagName || "").toUpperCase() === "TEMPLATE") {
        return ch;
      }
    }
    return null;
  }

  function stateOf(doc) {
    let st = STATE_BY_DOC.get(doc);
    if (st) return st;
    st = {
      installed: false,
      origGetElementById: null,
      origQuerySelector: null,
      origQuerySelectorAll: null,
      unhydrated: new Set(),
      unhydratedById: new Map(),
      hydratedCount: 0,
      totalLazy: 0,
      innerIdIndex: null,
      globalEnhancers: [],
      perDialogHooks: new WeakMap(),
      dialogShims: new WeakMap(),
      traceHydrate: null,
    };
    STATE_BY_DOC.set(doc, st);
    return st;
  }

  function collectIdsFromSubtree(root, fn) {
    if (!root || !root.childNodes) return;
    const stack = [];
    for (let i = root.childNodes.length - 1; i >= 0; i -= 1) {
      stack.push(root.childNodes[i]);
    }
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || node.nodeType !== 1) continue;
      const id = node.id || node.getAttribute?.("id");
      if (id) fn(id);
      const kids = node.childNodes;
      if (kids && kids.length > 0) {
        for (let i = kids.length - 1; i >= 0; i -= 1) {
          stack.push(kids[i]);
        }
      }
    }
  }

  function ensureInnerIdIndex(st) {
    if (st.innerIdIndex) return st.innerIdIndex;
    const map = new Map();
    for (const dlg of st.unhydrated) {
      const tpl = findLazyTemplate(dlg);
      if (!tpl || !tpl.content) continue;
      collectIdsFromSubtree(tpl.content, (id) => {
        if (!map.has(id)) map.set(id, dlg);
      });
    }
    st.innerIdIndex = map;
    return map;
  }

  function lookupInnerIdOwner(st, id) {
    if (!id || st.unhydrated.size === 0) return null;
    return ensureInnerIdIndex(st).get(id) || null;
  }

  function unwrapDialogMethods(dlg, st) {
    const shims = st.dialogShims.get(dlg);
    if (!shims) return;
    st.dialogShims.delete(dlg);
    for (const method of WRAPPED_DIALOG_METHODS) {
      const entry = shims[method];
      if (!entry || dlg[method] !== entry.fn) continue;
      if (entry.hadOwn) {
        dlg[method] = entry.underlying;
      } else {
        delete dlg[method];
      }
    }
  }

  function wrapDialogMethods(dlg, doc, st) {
    if (st.dialogShims.has(dlg)) return;
    const shims = {};
    for (const method of WRAPPED_DIALOG_METHODS) {
      const hadOwn = Object.prototype.hasOwnProperty.call(dlg, method);
      const underlying = dlg[method];
      const fn = function (...args) {
        if (st.unhydrated.has(this)) {
          const wasTop = this[method] === fn;
          hydrateDialog(this, doc);
          if (wasTop) {
            const current = this[method];
            if (typeof current === "function" && current !== fn) {
              return current.apply(this, args);
            }
          }
        }
        return typeof underlying === "function" ? underlying.apply(this, args) : undefined;
      };
      shims[method] = { fn, underlying, hadOwn };
      dlg[method] = fn;
    }
    st.dialogShims.set(dlg, shims);
  }

  function runScopedEnhancers(dlg, doc, st) {
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, dlg);
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(doc, dlg);
    host.__CONSORSOFFICE_NUMBER_STEPPER__?.enhanceNumberFields?.(doc, dlg);
    host.__CONSORSOFFICE_COLOR_PICKER__?.enhanceDialogColorPickers?.(dlg);
    for (const closer of dlg.querySelectorAll("[data-dialog-close]")) {
      closer.addEventListener("click", () => closer.closest("dialog")?.close?.());
    }
    for (let i = 0; i < st.globalEnhancers.length; i += 1) {
      st.globalEnhancers[i](dlg, doc);
    }
  }

  function isDialogLike(node) {
    if (!node || typeof node !== "object") return false;
    if (node.tagName !== undefined && node.tagName !== null && node.tagName !== "") {
      return String(node.tagName).toUpperCase() === "DIALOG";
    }
    return typeof node.showModal === "function";
  }

  function resolveDialog(dialogOrId, doc, st) {
    if (!dialogOrId) return null;
    const candidate = typeof dialogOrId === "string"
      ? (st.origGetElementById ? st.origGetElementById(dialogOrId) : doc.getElementById(dialogOrId))
      : (typeof dialogOrId === "object" ? dialogOrId : null);
    return isDialogLike(candidate) ? candidate : null;
  }

  function hydrateDialog(dialogOrId, doc = host.document) {
    if (!doc) return null;
    const st = stateOf(doc);
    if (!st.installed) install(doc);
    const dlg = resolveDialog(dialogOrId, doc, st);
    if (!dlg) return null;
    if (!st.unhydrated.has(dlg)) return dlg;

    st.unhydrated.delete(dlg);
    if (dlg.id) st.unhydratedById.delete(dlg.id);
    st.hydratedCount += 1;
    unwrapDialogMethods(dlg, st);

    const tpl = findLazyTemplate(dlg);
    if (tpl) {
      const frag = tpl.content;
      if (st.innerIdIndex && frag) {
        collectIdsFromSubtree(frag, (id) => {
          if (st.innerIdIndex.get(id) === dlg) st.innerIdIndex.delete(id);
        });
      }
      tpl.remove();
      if (frag) dlg.appendChild(frag);
    }

    if (typeof st.traceHydrate === "function") {
      st.traceHydrate(dlg.id || "", new Error("hydrate").stack || "");
    }

    runScopedEnhancers(dlg, doc, st);

    const hooks = st.perDialogHooks.get(dlg);
    if (hooks && hooks.length > 0) {
      st.perDialogHooks.delete(dlg);
      let firstErr = null;
      try {
        for (let i = 0; i < hooks.length; i += 1) {
          try {
            hooks[i](dlg, doc);
          } catch (err) {
            if (!firstErr) firstErr = err;
          }
        }
      } finally {
        const cs = host.__CONSORSOFFICE_CUSTOM_SELECT__;
        if (cs?.syncCustomSelect) {
          for (const sel of dlg.querySelectorAll("select")) cs.syncCustomSelect(sel);
        }
      }
      if (firstErr) throw firstErr;
    }
    return dlg;
  }

  function splitTopLevelSelectors(sel) {
    const out = [];
    let start = 0;
    let paren = 0;
    let bracket = 0;
    let quote = "";
    for (let i = 0; i < sel.length; i += 1) {
      const ch = sel[i];
      if (quote) {
        if (ch === "\\") { i += 1; continue; }
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === "(") { paren += 1; continue; }
      if (ch === ")") { if (paren > 0) paren -= 1; continue; }
      if (ch === "[") { bracket += 1; continue; }
      if (ch === "]") { if (bracket > 0) bracket -= 1; continue; }
      if (ch === "," && paren === 0 && bracket === 0) {
        out.push(sel.slice(start, i));
        start = i + 1;
      }
    }
    out.push(sel.slice(start));
    return out;
  }

  function readBracketEnd(str, openIdx) {
    let quote = "";
    for (let i = openIdx + 1; i < str.length; i += 1) {
      const ch = str[i];
      if (quote) {
        if (ch === "\\") { i += 1; continue; }
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === "]") return i;
    }
    return str.length - 1;
  }

  function readParenEnd(str, openIdx) {
    let depth = 1;
    let quote = "";
    for (let i = openIdx + 1; i < str.length; i += 1) {
      const ch = str[i];
      if (quote) {
        if (ch === "\\") { i += 1; continue; }
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return str.length - 1;
  }

  function parseExactAttrSelector(inner) {
    const m = /^\s*(id|for)\s*=\s*(?:"([^"]*)"|'([^']*)'|([A-Za-z0-9_-]+))(?:\s+[is])?\s*$/i.exec(inner);
    if (!m) return null;
    return { attr: m[1].toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? "" };
  }

  function skipToClosingParen(str, startIdx) {
    let depth = 1;
    let quote = "";
    for (let i = startIdx; i < str.length; i += 1) {
      const ch = str[i];
      if (quote) {
        if (ch === "\\") { i += 1; continue; }
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
    }
    return str.length;
  }

  function shellSelectorNeedsHydration(branch, afterIdx, dlg) {
    let i = afterIdx;
    let requiresOpen = false;
    let hasDescendantPseudo = false;
    while (i < branch.length) {
      const ch = branch[i];
      if (ch === ")") {
        i += 1;
        continue;
      }
      if (ch === ",") {
        i = skipToClosingParen(branch, i + 1);
        continue;
      }
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        let k = i + 1;
        while (k < branch.length && (branch[k] === " " || branch[k] === "\t" || branch[k] === "\n" || branch[k] === "\r")) k += 1;
        if (k < branch.length && (branch[k] === "," || branch[k] === ")")) {
          i = k;
          continue;
        }
        i = k;
        break;
      }
      if (ch === ">" || ch === "+" || ch === "~") {
        break;
      }
      if (ch === "[") {
        const end = readBracketEnd(branch, i);
        const inside = branch.slice(i + 1, end).trim();
        if (/^open(?:\s*=|$)/i.test(inside)) requiresOpen = true;
        i = end + 1;
        continue;
      }
      if (ch === ":") {
        const start = i + 1;
        let j = start;
        while (j < branch.length && (IDENT_CHAR_RE.test(branch[j]) || branch[j] === ":")) j += 1;
        const name = branch.slice(start, j).toLowerCase();
        if (name === "open" || name === "modal") requiresOpen = true;
        if (j < branch.length && branch[j] === "(") {
          if (name === "has") hasDescendantPseudo = true;
          i = readParenEnd(branch, j) + 1;
          continue;
        }
        i = j;
        continue;
      }
      i += 1;
    }
    if (requiresOpen && !dlg.open) return false;
    if (hasDescendantPseudo) return true;
    if (i >= branch.length) return false;
    const next = branch[i];
    if (next === "+" || next === "~") return false;
    return true;
  }

  function hydrateForIdRef(st, doc, branch, afterIdx, id, allowShellCheck) {
    if (!id) return;
    if (allowShellCheck) {
      const dlg = st.unhydratedById.get(id);
      if (dlg) {
        if (shellSelectorNeedsHydration(branch, afterIdx, dlg)) {
          hydrateDialog(dlg, doc);
        }
        return;
      }
    }
    if (st.origGetElementById && !st.origGetElementById(id)) {
      const owner = lookupInnerIdOwner(st, id);
      if (owner) hydrateDialog(owner, doc);
    }
  }

  function scanSelectorBranch(st, doc, branch) {
    let quote = "";
    const parenIsNotStack = [];
    let notDepth = 0;
    for (let i = 0; i < branch.length && st.unhydrated.size > 0; i += 1) {
      const ch = branch[i];
      if (quote) {
        if (ch === "\\") { i += 1; continue; }
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === "(") {
        const before = branch.slice(0, i);
        const isNot = /:not$/i.test(before);
        parenIsNotStack.push(isNot);
        if (isNot) notDepth += 1;
        continue;
      }
      if (ch === ")") {
        const wasNot = parenIsNotStack.pop();
        if (wasNot && notDepth > 0) notDepth -= 1;
        continue;
      }
      if (ch === "[") {
        const end = readBracketEnd(branch, i);
        if (notDepth === 0) {
          const parsed = parseExactAttrSelector(branch.slice(i + 1, end));
          if (parsed && parsed.value) {
            hydrateForIdRef(st, doc, branch, end + 1, parsed.value, parsed.attr === "id");
          }
        }
        i = end;
        continue;
      }
      if (ch === "#" && notDepth === 0) {
        let j = i + 1;
        while (j < branch.length && IDENT_CHAR_RE.test(branch[j])) j += 1;
        if (j > i + 1) {
          hydrateForIdRef(st, doc, branch, j, branch.slice(i + 1, j), true);
          i = j - 1;
        }
      }
    }
  }

  function maybeHydrateForSelector(st, doc, sel) {
    if (st.unhydrated.size === 0 || typeof sel !== "string") return;
    if (sel.indexOf("#") < 0 && sel.indexOf("[") < 0) return;
    const branches = splitTopLevelSelectors(sel);
    for (let i = 0; i < branches.length && st.unhydrated.size > 0; i += 1) {
      scanSelectorBranch(st, doc, branches[i]);
    }
  }

  function hydrateAll(doc = host.document) {
    if (!doc) return 0;
    const st = stateOf(doc);
    if (!st.installed) install(doc);
    let count = 0;
    for (const dlg of Array.from(st.unhydrated)) {
      hydrateDialog(dlg, doc);
      count += 1;
    }
    return count;
  }

  function install(doc = host.document) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const st = stateOf(doc);
    if (st.installed) return st;
    st.installed = true;

    const origGetElementById = doc.getElementById.bind(doc);
    const origQuerySelector = doc.querySelector.bind(doc);
    const origQuerySelectorAll = doc.querySelectorAll.bind(doc);
    st.origGetElementById = origGetElementById;
    st.origQuerySelector = origQuerySelector;
    st.origQuerySelectorAll = origQuerySelectorAll;

    for (const dlg of origQuerySelectorAll("dialog")) {
      if (!findLazyTemplate(dlg)) continue;
      st.unhydrated.add(dlg);
      if (dlg.id) st.unhydratedById.set(dlg.id, dlg);
      st.totalLazy += 1;
      wrapDialogMethods(dlg, doc, st);
    }

    doc.getElementById = function (id) {
      const found = origGetElementById(id);
      if (found || st.unhydrated.size === 0) return found;
      const owner = lookupInnerIdOwner(st, String(id ?? ""));
      if (!owner) return null;
      hydrateDialog(owner, doc);
      return origGetElementById(id);
    };

    doc.querySelector = function (sel) {
      maybeHydrateForSelector(st, doc, sel);
      return origQuerySelector(sel);
    };

    doc.querySelectorAll = function (sel) {
      maybeHydrateForSelector(st, doc, sel);
      return origQuerySelectorAll(sel);
    };

    return st;
  }

  function onHydrate(dialogOrId, fn, doc = host.document) {
    if (typeof fn !== "function" || !doc) return;
    const st = stateOf(doc);
    if (!st.installed) install(doc);
    const dlg = resolveDialog(dialogOrId, doc, st);
    if (!dlg) return;
    if (!st.unhydrated.has(dlg)) {
      fn(dlg, doc);
      return;
    }
    let list = st.perDialogHooks.get(dlg);
    if (!list) {
      list = [];
      st.perDialogHooks.set(dlg, list);
    }
    list.push(fn);
  }

  function addGlobalEnhancer(fn, doc = host.document) {
    if (typeof fn !== "function" || !doc) return;
    const st = stateOf(doc);
    if (!st.installed) install(doc);
    if (!st.globalEnhancers.includes(fn)) st.globalEnhancers.push(fn);
  }

  function isPending(dialogOrId, doc = host.document) {
    if (!doc) return false;
    const st = STATE_BY_DOC.get(doc);
    if (!st) return false;
    const dlg = resolveDialog(dialogOrId, doc, st);
    return Boolean(dlg && st.unhydrated.has(dlg));
  }

  function isHydrated(dialogOrId, doc = host.document) {
    if (!doc) return false;
    const st = STATE_BY_DOC.get(doc);
    if (!st) return false;
    const dlg = resolveDialog(dialogOrId, doc, st);
    return Boolean(dlg && !st.unhydrated.has(dlg));
  }

  function stats(doc = host.document) {
    const st = doc ? STATE_BY_DOC.get(doc) : null;
    if (!st) return { totalLazy: 0, pending: 0, hydrated: 0, indexBuilt: false };
    return {
      totalLazy: st.totalLazy,
      pending: st.unhydrated.size,
      hydrated: st.hydratedCount,
      indexBuilt: st.innerIdIndex !== null,
    };
  }

  function setTracer(fn, doc = host.document) {
    if (!doc) return;
    stateOf(doc).traceHydrate = typeof fn === "function" ? fn : null;
  }

  // Alt+letter access keys of the open dialog: the explicit data-accesskey control first, then the visible
  // label, button or option whose text shows (X), and finally a label beside a group or list.
  function visibleInDialog(dialog, el) {
    if (!el || !dialog) return false;
    if (typeof dialog.contains === "function" ? !dialog.contains(el) : el.closest?.("dialog") !== dialog) return false;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden === true || node.hasAttribute?.("hidden")) return false;
      if (/display\s*:\s*none/i.test(String(node.getAttribute?.("style") || ""))) return false;
    }
    return true;
  }

  function nextSiblingElement(el) {
    if ("nextElementSibling" in el) return el.nextElementSibling || null;
    const parent = el.parentElement;
    if (!parent) return null;
    const children = parent.children || [];
    const index = Array.prototype.indexOf.call(children, el);
    return index >= 0 ? children[index + 1] || null : null;
  }

  function selectTriggerOf(dialog, select) {
    const id = select?.id;
    if (!id) return select;
    return dialog.querySelector?.(`.custom-select[data-select-id="${id}"] .custom-select-trigger`) || select;
  }

  function focusableListTarget(list) {
    if (!list) return null;
    const marked = list.querySelector?.("[aria-selected='true'], [role='option'], li");
    const target = marked || list;
    if (!target.hasAttribute?.("tabindex")) target.setAttribute?.("tabindex", "-1");
    return target;
  }

  function resolveAccessKey(dialog, letter) {
    if (!dialog || typeof dialog.querySelectorAll !== "function") return null;
    const upper = String(letter || "").toUpperCase();
    const lower = upper.toLowerCase();
    if (!/^[a-z]$/.test(lower)) return null;
    const explicit = Array.from(dialog.querySelectorAll("[data-accesskey]")).find((el) => (
      String(el.getAttribute?.("data-accesskey") || "").toLowerCase() === lower && visibleInDialog(dialog, el)
    ));
    if (explicit) {
      const isSelect = String(explicit.tagName || "").toUpperCase() === "SELECT";
      return { target: isSelect ? selectTriggerOf(dialog, explicit) : explicit, option: null };
    }
    const mark = `(${upper})`;
    const candidates = Array.from(dialog.querySelectorAll("label, button, option, .dialog-label"));
    for (const el of candidates) {
      if (el.closest?.(".custom-select-menu, .custom-select-trigger") || !visibleInDialog(dialog, el)) continue;
      if (!String(el.textContent || "").includes(mark)) continue;
      const tag = String(el.tagName || "").toUpperCase();
      if (tag === "OPTION") {
        const select = el.closest?.("select");
        if (!select || !visibleInDialog(dialog, select)) continue;
        return { target: selectTriggerOf(dialog, select), option: { select, value: el.value } };
      }
      if (tag === "BUTTON") return { target: el, option: null };
      if (tag === "LABEL") {
        const forId = el.getAttribute?.("for");
        const control = (forId && dialog.ownerDocument?.getElementById?.(forId)) || el.querySelector?.("input, select, textarea");
        if (!control || !visibleInDialog(dialog, control)) continue;
        const isSelect = String(control.tagName || "").toUpperCase() === "SELECT";
        return { target: isSelect ? selectTriggerOf(dialog, control) : control, option: null };
      }
      if (el.classList?.contains("dialog-label")) {
        const sibling = nextSiblingElement(el);
        if (!sibling) continue;
        if (sibling.matches?.(".sb-color-host, .dialog-color-host")) {
          const button = sibling.querySelector?.("button.dialog-swatch, button");
          if (button) return { target: button, option: null };
          continue;
        }
        if (sibling.matches?.(".dialog-btn-group, .dialog-radio-group, .sheet-line-choices, [role='group'], [role='radiogroup']")) {
          const button = sibling.querySelector?.("button, input");
          if (button) return { target: button, option: null };
          continue;
        }
        if (sibling.matches?.("ul, ol, [role='listbox']")) {
          return { target: focusableListTarget(sibling), option: null };
        }
        if (sibling.matches?.("button, input, select, textarea")) {
          const isSelect = String(sibling.tagName || "").toUpperCase() === "SELECT";
          return { target: isSelect ? selectTriggerOf(dialog, sibling) : sibling, option: null };
        }
      }
    }
    return null;
  }

  function handleAccessKey(ev, dialog) {
    if (!ev || !ev.altKey || ev.ctrlKey || ev.metaKey || ev.defaultPrevented) return false;
    const letter = /^Key[A-Z]$/.test(String(ev.code || "")) ? String(ev.code).slice(3).toLowerCase() : String(ev.key || "").toLowerCase();
    const hit = resolveAccessKey(dialog, letter);
    if (!hit?.target) return false;
    const target = hit.target;
    if (hit.option) {
      const { select, value } = hit.option;
      if (select.value !== value) {
        select.value = value;
        const EventCtor = dialog.ownerDocument?.defaultView?.Event || host.Event;
        const change = typeof EventCtor === "function" ? new EventCtor("change", { bubbles: true }) : { type: "change", bubbles: true, target: select };
        select.dispatchEvent?.(change);
      }
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    }
    target.focus?.();
    const tag = String(target.tagName || "").toUpperCase();
    const type = String(target.getAttribute?.("type") || "").toLowerCase();
    if (tag === "BUTTON" || type === "checkbox" || type === "radio") target.click?.();
    ev.preventDefault?.();
    return true;
  }

  if (host.document) {
    install(host.document);
  }

  host.__CONSORSOFFICE_DIALOG_LAZY__ = {
    install,
    hydrateDialog,
    hydrateAll,
    onHydrate,
    addGlobalEnhancer,
    isPending,
    isHydrated,
    stats,
    setTracer,
    handleAccessKey,
    resolveAccessKey,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
