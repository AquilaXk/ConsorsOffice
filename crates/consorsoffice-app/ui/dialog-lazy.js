(function (host) {
  "use strict";

  // Lazy <dialog><template> hydration registry (R2-P0-08).
  // Keeps dormant dialog subtrees inside native inert <template> elements until first demand,
  // then moves the pre-parsed DocumentFragment into <dialog> in O(1), runs scoped widget and
  // chrome enhancers on that dialog alone, and invokes deferred per-dialog bind callbacks.

  const STATE_BY_DOC = new WeakMap();
  const ID_TOKEN_RE = /#([A-Za-z0-9_-]+)/g;
  const FOR_ATTR_RE = /\bfor=["']([A-Za-z0-9_-]+)["']/g;
  const DIALOG_ONLY_TAIL_RE = /^(?:\[open\]|:open|:not\(\[open\]\))+$/;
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
      hydrated: new WeakSet(),
      hydratedIds: new Set(),
      totalLazy: 0,
      innerIdIndex: null,
      globalEnhancers: [],
      perDialogHooks: new Map(),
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
      if (dlg[method] === shims[method]) {
        delete dlg[method];
      }
    }
  }

  function wrapDialogMethods(dlg, doc, st) {
    if (st.dialogShims.has(dlg)) return;
    const shims = {};
    for (const method of WRAPPED_DIALOG_METHODS) {
      const underlying = dlg[method];
      const fn = function (...args) {
        if (st.unhydrated.has(this)) {
          hydrateDialog(this, doc);
          const current = this[method];
          if (typeof current === "function" && current !== fn) {
            return current.apply(this, args);
          }
        }
        return typeof underlying === "function" ? underlying.apply(this, args) : undefined;
      };
      shims[method] = fn;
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

  function resolveDialog(dialogOrId, doc, st) {
    if (!dialogOrId) return null;
    if (typeof dialogOrId === "string") {
      return st.origGetElementById ? st.origGetElementById(dialogOrId) : doc.getElementById(dialogOrId);
    }
    return dialogOrId;
  }

  function hydrateDialog(dialogOrId, doc = host.document) {
    if (!doc) return null;
    const st = stateOf(doc);
    if (!st.installed) install(doc);
    const dlg = resolveDialog(dialogOrId, doc, st);
    if (!dlg || String(dlg.tagName || "").toUpperCase() !== "DIALOG") return dlg || null;
    if (!st.unhydrated.has(dlg)) return dlg;

    st.unhydrated.delete(dlg);
    if (dlg.id) st.unhydratedById.delete(dlg.id);
    st.hydrated.add(dlg);
    if (dlg.id) st.hydratedIds.add(dlg.id);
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

    if (dlg.id) {
      const hooks = st.perDialogHooks.get(dlg.id);
      if (hooks && hooks.length > 0) {
        st.perDialogHooks.delete(dlg.id);
        for (let i = 0; i < hooks.length; i += 1) {
          hooks[i](dlg, doc);
        }
        const cs = host.__CONSORSOFFICE_CUSTOM_SELECT__;
        if (cs?.syncCustomSelect) {
          for (const sel of dlg.querySelectorAll("select")) cs.syncCustomSelect(sel);
        }
      }
    }
    return dlg;
  }

  function maybeHydrateForSelector(st, doc, sel) {
    if (st.unhydrated.size === 0 || typeof sel !== "string") return;
    const hasHash = sel.indexOf("#") >= 0;
    const hasFor = sel.indexOf("for=") >= 0;
    if (!hasHash && !hasFor) return;

    if (hasHash) {
      ID_TOKEN_RE.lastIndex = 0;
      let m;
      while ((m = ID_TOKEN_RE.exec(sel)) !== null) {
        const id = m[1];
        const before = sel.slice(0, m.index);
        if (/:not\(\s*$/.test(before)) continue;
        const dlg = st.unhydratedById.get(id);
        if (dlg) {
          const rest = sel.slice(ID_TOKEN_RE.lastIndex).split(",")[0].trim();
          if (rest && !DIALOG_ONLY_TAIL_RE.test(rest)) {
            hydrateDialog(dlg, doc);
          }
          continue;
        }
        if (st.origGetElementById && !st.origGetElementById(id)) {
          const owner = lookupInnerIdOwner(st, id);
          if (owner) hydrateDialog(owner, doc);
        }
      }
    }

    if (hasFor && st.unhydrated.size > 0) {
      FOR_ATTR_RE.lastIndex = 0;
      let m;
      while ((m = FOR_ATTR_RE.exec(sel)) !== null) {
        const id = m[1];
        if (st.origGetElementById && !st.origGetElementById(id)) {
          const owner = lookupInnerIdOwner(st, id);
          if (owner) hydrateDialog(owner, doc);
        }
      }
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

  function onHydrate(dialogId, fn, doc = host.document) {
    if (typeof fn !== "function" || !doc) return;
    const st = stateOf(doc);
    if (!st.installed) install(doc);
    const dlg = resolveDialog(dialogId, doc, st);
    if (!dlg) return;
    if (!st.unhydrated.has(dlg)) {
      fn(dlg, doc);
      return;
    }
    let list = st.perDialogHooks.get(dialogId);
    if (!list) {
      list = [];
      st.perDialogHooks.set(dialogId, list);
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
      hydrated: st.hydratedIds.size,
      indexBuilt: st.innerIdIndex !== null,
    };
  }

  function setTracer(fn, doc = host.document) {
    if (!doc) return;
    stateOf(doc).traceHydrate = typeof fn === "function" ? fn : null;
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
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
