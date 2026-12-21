(function (host) {
  "use strict";

  // Incremental shell UI partial-mount adapter (PD-538).
  //
  // Scope boundary: mounts isolated reactive roots strictly inside shell UI containers (overlays,
  // dialogs, panels, menus). Document, sheet, slide, base, board, PDF, and embedded HWP editing
  // cores stay direct-control and must never be wrapped by this adapter.
  //
  // Security/CSP boundary: uses document.createElement, textContent, and setAttribute exclusively;
  // never writes innerHTML/outerHTML or inline style attributes.

  const MOUNTED_ROOTS = new WeakMap();
  const FORBIDDEN_CSP_PROPS = new Set(["style", "innerhtml", "outerhtml", "srcdoc"]);
  const HTML_BOOLEAN_ATTRS = new Set([
    "disabled", "hidden", "checked", "readonly", "required", "multiple", "selected", "open",
  ]);

  function getSolid() {
    const runtime = host.__CONSORSOFFICE_SOLID__;
    if (!runtime || typeof runtime.createRoot !== "function" || typeof runtime.createSignal !== "function") {
      return null;
    }
    return runtime;
  }

  function isAvailable() {
    return getSolid() !== null;
  }

  function onReady(fn) {
    if (typeof fn !== "function") {
      throw new TypeError("onReady requires a callback function");
    }
    const runtime = getSolid();
    if (runtime) {
      fn(runtime);
      return () => {};
    }
    if (!Array.isArray(host.__CONSORSOFFICE_SOLID_READY_CBS__)) {
      host.__CONSORSOFFICE_SOLID_READY_CBS__ = [];
    }
    host.__CONSORSOFFICE_SOLID_READY_CBS__.push(fn);
    return () => {
      const list = host.__CONSORSOFFICE_SOLID_READY_CBS__;
      if (!Array.isArray(list)) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    };
  }

  function isPlainObject(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  }

  function isContainerElement(node) {
    return Boolean(node && typeof node === "object" && typeof node.appendChild === "function" && typeof node.removeChild === "function");
  }

  function clearChildren(parent) {
    while (parent.firstChild) parent.removeChild(parent.firstChild);
  }

  /**
   * Connects an imperative shell event source to a reactive signal inside the active root and
   * automatically unsubscribes on root disposal.
   */
  function createShellSignalBridge(subscribe, getSnapshot) {
    const Solid = getSolid();
    if (!Solid) throw new Error("Reactive runtime is not initialized");
    if (typeof subscribe !== "function" || typeof getSnapshot !== "function") {
      throw new TypeError("createShellSignalBridge requires subscribe and getSnapshot functions");
    }
    const [value, setValue] = Solid.createSignal(getSnapshot());
    const unsub = subscribe(() => {
      setValue(() => getSnapshot());
    });
    if (typeof unsub === "function") {
      Solid.onCleanup(() => unsub());
    }
    return value;
  }

  function createDomHelpers(doc, Solid) {
    function createEl(tag, props, children) {
      const node = doc.createElement(tag);
      if (props && typeof props === "object") {
        for (const key in props) {
          if (!Object.hasOwn(props, key)) continue;
          const val = props[key];
          if (val === undefined || val === null) continue;
          const lower = key.toLowerCase();
          if (FORBIDDEN_CSP_PROPS.has(lower)) {
            throw new Error(`Prop "${key}" is forbidden by the shell CSP contract`);
          }
          if (lower.startsWith("on")) {
            if (lower.length <= 2 || typeof val !== "function") {
              throw new Error(`Inline event handler prop "${key}" is forbidden by the shell CSP contract`);
            }
            const eventName = lower.slice(2);
            node.addEventListener(eventName, val);
            Solid.onCleanup(() => node.removeEventListener?.(eventName, val));
          } else if (key === "className") {
            node.className = String(val);
          } else if (key === "id") {
            node.id = String(val);
          } else if (key === "textContent") {
            node.textContent = String(val);
          } else if (key === "type") {
            node.type = String(val);
          } else if (HTML_BOOLEAN_ATTRS.has(lower) && typeof val === "boolean") {
            if (val) node.setAttribute(lower, "");
            else node.removeAttribute?.(lower);
          } else {
            node.setAttribute(key, String(val));
          }
        }
      }
      if (Array.isArray(children)) {
        for (let i = 0; i < children.length; i += 1) {
          if (children[i]) node.appendChild(children[i]);
        }
      } else if (children) {
        node.appendChild(children);
      }
      return node;
    }

    /**
     * Keyed/referential DOM list reconciler backed by Solid.mapArray.
     * Existing DOM nodes whose item object reference survives stay mounted in place without
     * teardown; removed items dispose their per-item reactive owner automatically.
     */
    function bindList(parent, itemsAccessor, renderItemFn, renderEmptyFn) {
      if (!isContainerElement(parent)) throw new TypeError("bindList requires a valid DOM container");
      if (typeof itemsAccessor !== "function" || typeof renderItemFn !== "function") {
        throw new TypeError("bindList requires itemsAccessor and renderItemFn functions");
      }
      const mapped = Solid.createMemo(Solid.mapArray(itemsAccessor, (item, index) => renderItemFn(item, index)));
      let emptyNode = null;
      let emptyDispose = null;

      function ensureEmptyNode() {
        if (emptyNode) return emptyNode;
        if (typeof renderEmptyFn !== "function") return null;
        let dispose = null;
        try {
          emptyNode = Solid.createRoot((d) => {
            dispose = d;
            return renderEmptyFn();
          });
          emptyDispose = dispose;
          return emptyNode;
        } catch (err) {
          dispose?.();
          emptyNode = null;
          emptyDispose = null;
          throw err;
        }
      }

      Solid.createEffect(() => {
        const nodes = mapped();
        if (!Array.isArray(nodes) || nodes.length === 0) {
          const empty = ensureEmptyNode();
          let cur = parent.firstChild;
          while (cur) {
            const next = cur.nextSibling;
            if (cur !== empty) parent.removeChild(cur);
            cur = next;
          }
          if (empty && empty.parentNode !== parent) parent.appendChild(empty);
          return;
        }

        if (emptyNode && emptyNode.parentNode === parent) {
          parent.removeChild(emptyNode);
        }

        if (parent.firstChild) {
          const keep = new Set(nodes);
          let cur = parent.firstChild;
          while (cur) {
            const next = cur.nextSibling;
            if (!keep.has(cur)) parent.removeChild(cur);
            cur = next;
          }
        }

        let cursor = parent.firstChild;
        for (let i = 0; i < nodes.length; i += 1) {
          const node = nodes[i];
          if (!node) continue;
          if (cursor === node) {
            cursor = cursor.nextSibling;
          } else {
            parent.insertBefore(node, cursor || null);
          }
        }
      });

      Solid.onCleanup(() => {
        if (emptyDispose) {
          const dispose = emptyDispose;
          emptyDispose = null;
          dispose();
        }
        if (emptyNode && emptyNode.parentNode === parent) parent.removeChild(emptyNode);
        emptyNode = null;
      });
    }

    return { el: createEl, bindList };
  }

  function unmountIsland(container) {
    if (!isContainerElement(container)) return false;
    const active = MOUNTED_ROOTS.get(container);
    if (!active) return false;
    MOUNTED_ROOTS.delete(container);
    active.dispose();
    clearChildren(container);
    if (container.dataset) delete container.dataset.eoSolidIsland;
    return true;
  }

  /**
   * Mounts (or idempotently updates) a reactive shell island inside `container`.
   *
   * - Same `name` already mounted on `container`: pushes `initialState` without remounting.
   * - Different `name` mounted on `container`: disposes the previous root before mounting.
   */
  function mountIsland(container, options, setupFn) {
    if (!isContainerElement(container)) {
      throw new TypeError("mountIsland requires a valid DOM container");
    }
    if (typeof setupFn !== "function") {
      throw new TypeError("mountIsland requires a setup function");
    }
    const Solid = getSolid();
    if (!Solid) {
      throw new Error("Reactive runtime is not initialized");
    }
    const name = typeof options?.name === "string" && options.name.trim() ? options.name.trim() : "shell-island";
    const hasInitialState = Boolean(options && Object.hasOwn(options, "initialState"));
    const initialState = hasInitialState ? options.initialState : {};
    const doc = options?.document || container.ownerDocument || host.document;

    const existing = MOUNTED_ROOTS.get(container);
    if (existing) {
      if (existing.name === name) {
        if (hasInitialState) existing.controller.update(initialState);
        return existing.controller;
      }
      unmountIsland(container);
    }

    clearChildren(container);
    if (container.dataset) container.dataset.eoSolidIsland = name;

    let disposeRoot = null;
    let mounted = true;
    let stateGetter = null;
    let stateSetter = null;
    let api = null;

    try {
      Solid.createRoot((dispose) => {
        disposeRoot = dispose;
        const [state, setState] = Solid.createSignal(
          isPlainObject(initialState) ? { ...initialState } : initialState
        );
        stateGetter = state;
        stateSetter = setState;

        const dom = createDomHelpers(doc, Solid);
        api = setupFn({
          Solid,
          container,
          document: doc,
          state,
          setState,
          el: dom.el,
          bindList: dom.bindList,
          createShellSignalBridge,
        });
      });
    } catch (err) {
      mounted = false;
      disposeRoot?.();
      clearChildren(container);
      if (container.dataset) delete container.dataset.eoSolidIsland;
      throw err;
    }

    const controller = {
      name,
      api,
      isMounted: () => mounted,
      getState: () => (mounted && stateGetter ? stateGetter() : null),
      update: (patch) => {
        if (!mounted || !stateSetter) return;
        Solid.batch(() => {
          stateSetter((prev) => {
            if (typeof patch === "function") return patch(prev);
            if (isPlainObject(prev) && isPlainObject(patch)) {
              return { ...prev, ...patch };
            }
            return patch;
          });
        });
      },
      unmount: () => unmountIsland(container),
    };

    MOUNTED_ROOTS.set(container, {
      name,
      controller,
      dispose: () => {
        if (!mounted) return;
        mounted = false;
        disposeRoot?.();
      },
    });

    return controller;
  }

  function getMountedIsland(container) {
    return MOUNTED_ROOTS.get(container)?.controller || null;
  }

  host.__CONSORSOFFICE_SOLID_ISLAND__ = Object.freeze({
    isAvailable,
    onReady,
    mountIsland,
    unmountIsland,
    getMountedIsland,
    createShellSignalBridge,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
