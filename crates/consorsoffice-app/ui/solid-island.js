(function (host) {
  "use strict";

  // Incremental shell UI partial-mount adapter (PD-535).
  //
  // Scope boundary: mounts isolated reactive roots strictly inside shell UI containers (overlays,
  // dialogs, panels, menus). Document, sheet, slide, base, board, PDF, and embedded HWP editing
  // cores stay direct-control and must never be wrapped by this adapter.
  //
  // Security/CSP boundary: uses document.createElement, textContent, and setAttribute exclusively;
  // never writes innerHTML/outerHTML or inline style attributes.

  const MOUNTED_ROOTS = new WeakMap();

  function getSolid() {
    const runtime = host.__EASYOFFICE_SOLID__;
    if (!runtime || typeof runtime.createRoot !== "function" || typeof runtime.createSignal !== "function") {
      return null;
    }
    return runtime;
  }

  function isAvailable() {
    return getSolid() !== null;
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
          if (key === "className") {
            node.className = String(val);
          } else if (key === "id") {
            node.id = String(val);
          } else if (key === "textContent") {
            node.textContent = String(val);
          } else if (key === "type") {
            node.type = String(val);
          } else if (key.charCodeAt(0) === 111 && key.charCodeAt(1) === 110 && typeof val === "function") {
            const eventName = key.slice(2).toLowerCase();
            node.addEventListener(eventName, val);
            Solid.onCleanup(() => node.removeEventListener?.(eventName, val));
          } else if (key === "style") {
            throw new Error("Inline style attributes are forbidden by the shell CSP contract");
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
      const mapped = Solid.createMemo(Solid.mapArray(itemsAccessor, (item, index) => renderItemFn(item, index)));
      let emptyNode = null;

      Solid.createEffect(() => {
        const nodes = mapped();
        if (!Array.isArray(nodes) || nodes.length === 0) {
          let cur = parent.firstChild;
          while (cur) {
            const next = cur.nextSibling;
            if (cur !== emptyNode) parent.removeChild(cur);
            cur = next;
          }
          if (typeof renderEmptyFn === "function") {
            if (!emptyNode) emptyNode = Solid.untrack(() => renderEmptyFn());
            if (emptyNode && emptyNode.parentNode !== parent) parent.appendChild(emptyNode);
          }
          return;
        }

        if (emptyNode && emptyNode.parentNode === parent) {
          parent.removeChild(emptyNode);
        }

        const keep = new Set(nodes);
        let cur = parent.firstChild;
        while (cur) {
          const next = cur.nextSibling;
          if (!keep.has(cur)) parent.removeChild(cur);
          cur = next;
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
    const initialState = options && Object.hasOwn(options, "initialState") ? options.initialState : {};
    const doc = options?.document || container.ownerDocument || host.document;

    const existing = MOUNTED_ROOTS.get(container);
    if (existing) {
      if (existing.name === name) {
        if (initialState && typeof initialState === "object") existing.controller.update(initialState);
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

    Solid.createRoot((dispose) => {
      disposeRoot = dispose;
      const [state, setState] = Solid.createSignal(
        initialState && typeof initialState === "object" ? { ...initialState } : initialState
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
            if (prev && typeof prev === "object" && patch && typeof patch === "object") {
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

  host.__EASYOFFICE_SOLID_ISLAND__ = Object.freeze({
    isAvailable,
    mountIsland,
    unmountIsland,
    getMountedIsland,
    createShellSignalBridge,
  });
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
