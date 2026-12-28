(function (host) {
  "use strict";

  // Combo boxes that look the same on every OS (PD-098, step 4b). The native `<select>` stays in
  // the DOM as the state holder (value, options, change events) and this layer draws the visible
  // control and its menu.
  //
  // Adapted from the reference app `apps/studio-host/src/ui/custom-select.ts` (MIT, Copyright (c) 2025-2026
  // Edward Kim; see THIRD_PARTY_NOTICES.md): the same class names (`custom-select`,
  // `custom-select-trigger/-value/-arrow/-menu/-option/-group`, `native-select-hidden`), the same
  // keyboard model (Enter/Space toggle, Esc closes, arrows step) and the same commit order
  // (set value, dispatch `change`, sync). TypeScript rewritten as JavaScript; programmatic
  // `select.value = x` assignments also refresh the visible label, because the app sets values
  // directly when it loads a deck.

  const SELECT_SELECTOR = [
    "select.sb-combo",
    "select.sb-ls-select",
    "select.dialog-select",
    "select.formula-select",
  ].join(",");
  const ENHANCED = new WeakMap();
  const KEY_STEP = { ArrowDown: 1, ArrowUp: -1 };

  function makeChangeEvent(select) {
    const EventCtor = host.Event;
    return typeof EventCtor === "function"
      ? new EventCtor("change", { bubbles: true })
      : { type: "change", bubbles: true, target: select };
  }

  function el(document, tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function cleanAriaLabel(raw) {
    return String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  }

  function createOptionRow(document, option, commit, select) {
    const row = el(document, "button", "custom-select-option");
    row.type = "button";
    row.tabIndex = -1;
    row.dataset.value = option.value;
    row.disabled = Boolean(option.disabled);
    row.setAttribute("role", "option");
    const iconSet = select?.dataset?.iconSet;
    if (iconSet && host.__CONSORSOFFICE_BORDER_STYLES__) {
      const iconNode = host.__CONSORSOFFICE_BORDER_STYLES__.element(document, iconSet, option.value, option.textContent || "");
      if (iconNode) {
        const icon = el(document, "span", "eo-option-icon");
        icon.setAttribute("aria-hidden", "true");
        icon.appendChild(iconNode);
        row.appendChild(icon);
        const label = cleanAriaLabel(option.textContent) || cleanAriaLabel(option.value);
        if (label) row.setAttribute("aria-label", label);
        else row.removeAttribute("aria-label");
        row.title = option.textContent || "";
      } else {
        row.textContent = option.textContent || "";
      }
    } else {
      row.textContent = option.textContent || "";
    }
    row.addEventListener("mousedown", (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      commit(option);
    });
    return row;
  }

  function appendMenuRows(document, menu, select, commit, options, optionByValue, rowByValue) {
    const addOption = (option) => {
      const row = createOptionRow(document, option, commit, select);
      options.push(option);
      if (!optionByValue.has(option.value)) optionByValue.set(option.value, option);
      if (!rowByValue.has(option.value)) rowByValue.set(option.value, row);
      menu.appendChild(row);
    };
    for (const child of select.children) {
      if (child.tagName === "OPTGROUP") {
        const label = el(document, "div", "custom-select-group");
        label.textContent = child.label || child.getAttribute("label") || "";
        menu.appendChild(label);
        for (const option of child.children) addOption(option);
      } else if (child.tagName === "OPTION") {
        addOption(child);
      }
    }
  }

  function selectedOption(select, options, optionByValue) {
    return optionByValue.get(select.value) || options[0] || null;
  }

  function stepSelection(select, options, delta) {
    if (options.length === 0) return;
    const start = options.findIndex((option) => option.value === select.value);
    for (let i = 1; i <= options.length; i += 1) {
      const next = options[(start + delta * i + options.length * i) % options.length];
      if (!next.disabled) {
        select.value = next.value;
        return;
      }
    }
  }

  // Wraps the element's `value` accessor so direct assignments refresh the visible label.
  function observeValue(select, onChange) {
    let proto = Object.getPrototypeOf(select);
    let descriptor = null;
    while (proto && !descriptor) {
      descriptor = Object.getOwnPropertyDescriptor(proto, "value");
      proto = Object.getPrototypeOf(proto);
    }
    if (!descriptor?.get || !descriptor.set) return;
    Object.defineProperty(select, "value", {
      configurable: true,
      get() {
        return descriptor.get.call(select);
      },
      set(next) {
        descriptor.set.call(select, next);
        onChange();
      },
    });
  }

  const BOUND_DOCS = new WeakSet();
  const OPEN_SELECT_BY_DOC = new WeakMap();

  function closeOpenSelect(document, exceptRoot) {
    const openSelectEl = OPEN_SELECT_BY_DOC.get(document);
    if (!openSelectEl || openSelectEl.root === exceptRoot) return;
    openSelectEl.close();
  }

  function isInactivePopupHost(document, root) {
    if (!root || root.isConnected === false) return true;
    const ownDialog = root.closest?.("dialog");
    if (ownDialog && !ownDialog.open) return true;
    const docked = host.__CONSORSOFFICE_DOCKED_PANELS__;
    const openModals = Array.from(document.querySelectorAll?.("dialog") || []).filter(
      (dlg) => dlg.open && !dlg.classList?.contains?.("find-dialog") && !(docked?.has?.(dlg.id) ?? dlg.id === "sheet-watch-dialog")
    );
    return openModals.length > 0 && !openModals.some((dlg) => dlg.contains?.(root));
  }

  function closeOpenIn(container) {
    const doc = container?.ownerDocument || container;
    if (!doc) return;
    const openSelectEl = OPEN_SELECT_BY_DOC.get(doc);
    if (!openSelectEl) return;
    if (!container?.ownerDocument || container.contains?.(openSelectEl.root) || openSelectEl.root.isConnected === false) {
      openSelectEl.close();
    }
  }

  function ensureDocListeners(document) {
    if (BOUND_DOCS.has(document)) return;
    BOUND_DOCS.add(document);
    const closeOutside = (event) => {
      const openSelectEl = OPEN_SELECT_BY_DOC.get(document);
      if (openSelectEl && !openSelectEl.root.contains(event.target)) {
        openSelectEl.close();
      }
    };
    document.addEventListener("mousedown", closeOutside, true);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      const openSelectEl = OPEN_SELECT_BY_DOC.get(document);
      if (!openSelectEl) return;
      if (isInactivePopupHost(document, openSelectEl.root)) {
        openSelectEl.close();
        return;
      }
      event.preventDefault?.();
      event.stopPropagation?.();
      openSelectEl.close();
      openSelectEl.trigger?.focus?.();
    }, true);
    document.addEventListener("close", (event) => {
      const openSelectEl = OPEN_SELECT_BY_DOC.get(document);
      if (openSelectEl && event.target?.contains?.(openSelectEl.root)) {
        openSelectEl.close();
      }
    }, true);
  }

  function enhanceCustomSelect(document, select) {
    if (ENHANCED.has(select) || select.dataset.nativeSelect === "true") return;
    ensureDocListeners(document);
    const root = el(document, "div", ("custom-select " + select.className).trim());
    root.dataset.selectId = select.id || "";
    if (select.dataset.iconSet) root.dataset.iconSet = select.dataset.iconSet;
    root.tabIndex = -1;
    const trigger = el(document, "button", "custom-select-trigger");
    trigger.type = "button";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    // The native select leaves the accessibility tree, so a `<label for>` name moves to the trigger.
    const labelEl = select.id ? document.querySelector(`label[for="${select.id}"]`) : null;
    const selectLabel = cleanAriaLabel(select.getAttribute("aria-label")) || cleanAriaLabel(select.getAttribute("title")) || cleanAriaLabel(labelEl?.textContent);
    if (selectLabel) trigger.setAttribute("aria-label", selectLabel);
    else trigger.removeAttribute("aria-label");
    const value = el(document, "span", "custom-select-value");
    const arrow = el(document, "span", "custom-select-arrow");
    arrow.setAttribute("aria-hidden", "true");
    const menu = el(document, "div", "custom-select-menu");
    menu.setAttribute("role", "listbox");
    if (selectLabel) menu.setAttribute("aria-label", selectLabel);
    else menu.removeAttribute("aria-label");
    const sizer = el(document, "span", "custom-select-sizer");
    sizer.setAttribute("aria-hidden", "true");
    trigger.appendChild(value);
    trigger.appendChild(sizer);
    trigger.appendChild(arrow);
    select.before(root);
    root.appendChild(trigger);
    root.appendChild(menu);
    root.appendChild(select);
    select.classList.add("native-select-hidden");
    // The trigger is the one Tab stop and the accessible control; the native select only holds state.
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");

    const options = [];
    const optParents = [];
    const optValues = [];
    const optTexts = [];
    const optDisabled = [];
    const groupNodes = [];
    const groupLabels = [];
    const groupOptionOffsets = [];
    const optionByValue = new Map();
    const rowByValue = new Map();
    let selectedRow = null;
    let lastValueText = null;
    let lastAriaLabel = null;

    const optionsChanged = () => {
      let optIdx = 0;
      let grpIdx = 0;
      for (const child of select.children) {
        if (child.tagName === "OPTGROUP") {
          const gLabel = child.label || child.getAttribute("label") || "";
          if (
            grpIdx >= groupLabels.length
            || groupNodes[grpIdx] !== child
            || groupLabels[grpIdx] !== gLabel
            || groupOptionOffsets[grpIdx] !== optIdx
          ) return true;
          grpIdx += 1;
          for (const opt of child.children) {
            if (
              optIdx >= options.length
              || options[optIdx] !== opt
              || optParents[optIdx] !== child
              || optValues[optIdx] !== opt.value
              || optTexts[optIdx] !== (opt.textContent || "")
              || optDisabled[optIdx] !== Boolean(opt.disabled)
            ) return true;
            optIdx += 1;
          }
        } else if (child.tagName === "OPTION") {
          if (
            optIdx >= options.length
            || options[optIdx] !== child
            || optParents[optIdx] !== select
            || optValues[optIdx] !== child.value
            || optTexts[optIdx] !== (child.textContent || "")
            || optDisabled[optIdx] !== Boolean(child.disabled)
          ) return true;
          optIdx += 1;
        }
      }
      return optIdx !== options.length || grpIdx !== groupLabels.length;
    };

    const sync = () => {
      const isDisabled = Boolean(select.disabled);
      root.dataset.value = select.value;
      root.classList.toggle("disabled", isDisabled);
      if (root.tabIndex !== -1) root.tabIndex = -1;
      if (trigger.disabled !== isDisabled) trigger.disabled = isDisabled;
      const nextText = (selectedOption(select, options, optionByValue)?.textContent || "").trim();
      const iconSet = select.dataset.iconSet;
      if (iconSet) root.dataset.iconSet = iconSet;
      else delete root.dataset.iconSet;
      const iconNode = iconSet && host.__CONSORSOFFICE_BORDER_STYLES__
        ? host.__CONSORSOFFICE_BORDER_STYLES__.element(document, iconSet, select.value, nextText)
        : null;
      if (iconNode) {
        root.classList.add("has-icon");
        if (lastValueText !== nextText || value.dataset.iconValue !== select.value) {
          value.replaceChildren(iconNode);
          value.title = nextText;
          value.dataset.iconValue = select.value;
          lastValueText = nextText;
        }
      } else {
        root.classList.remove("has-icon");
        delete value.dataset.iconValue;
        if (nextText !== lastValueText) {
          value.textContent = nextText;
          value.title = nextText;
          lastValueText = nextText;
        }
      }
      const label = cleanAriaLabel(select.getAttribute("aria-label")) || cleanAriaLabel(select.getAttribute("title")) || selectLabel;
      const nextAria = label ? (nextText ? `${label}: ${nextText}` : label) : "";
      if (nextAria !== lastAriaLabel) {
        if (nextAria) trigger.setAttribute("aria-label", nextAria);
        else trigger.removeAttribute("aria-label");
        lastAriaLabel = nextAria;
      }
      const menuLabel = label || "";
      if (menu.getAttribute("aria-label") !== (menuLabel || null)) {
        if (menuLabel) menu.setAttribute("aria-label", menuLabel);
        else menu.removeAttribute("aria-label");
      }
      const nextRow = rowByValue.get(select.value) || null;
      if (selectedRow !== nextRow) {
        if (selectedRow) {
          selectedRow.classList.remove("selected");
          selectedRow.setAttribute("aria-selected", "false");
        }
        if (nextRow) {
          nextRow.classList.add("selected");
          nextRow.setAttribute("aria-selected", "true");
        }
        selectedRow = nextRow;
      }
    };
    let detachedLayer = false;
    let cleanupLayer = null;
    const clearDetachedLayer = () => {
      cleanupLayer?.();
      cleanupLayer = null;
      if (!detachedLayer) return;
      detachedLayer = false;
      try { menu.hidePopover?.(); } catch {}
      menu.removeAttribute?.("popover");
      for (const prop of ["position", "inset", "margin", "left", "top", "right", "bottom", "minWidth", "maxHeight", "zIndex"]) {
        menu.style[prop] = "";
      }
    };
    const placeDetachedLayer = () => {
      if (!root.closest?.(".tb-scroll-viewport, .tb-scrollable, #board-style-bar, .eo-style-bar")) return;
      const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect(node) ?? node.getBoundingClientRect();
      const rect = trigger.getBoundingClientRect ? screenRect(trigger) : undefined;
      if (!rect || !(rect.width > 0) || !(rect.height > 0)) return;
      detachedLayer = true;
      if (typeof menu.showPopover === "function") {
        menu.setAttribute("popover", "manual");
        try { menu.showPopover(); } catch {}
      }
      const win = document.defaultView || globalThis;
      const vw = win.innerWidth || 1024;
      const vh = win.innerHeight || 768;
      menu.style.position = "fixed";
      menu.style.inset = "auto";
      menu.style.margin = "0";
      menu.style.right = "auto";
      menu.style.bottom = "auto";
      menu.style.zIndex = "9999";
      menu.style.minWidth = Math.round(rect.width) + "px";
      const spaceBelow = Math.max(80, vh - rect.bottom - 8);
      const spaceAbove = Math.max(80, rect.top - 8);
      const placeAbove = spaceBelow < 160 && spaceAbove > spaceBelow;
      // The menu keeps the sheet rule's own max-height (260px by default, the home 형식 list 300px).
      let cap = 240;
      try {
        const declared = Number.parseFloat(win.getComputedStyle?.(menu)?.maxHeight || "");
        if (Number.isFinite(declared) && declared > 0) cap = Math.min(480, declared);
      } catch { /* keep the default cap */ }
      const maxH = Math.min(cap, placeAbove ? spaceAbove : spaceBelow);
      menu.style.maxHeight = maxH + "px";
      const mr = menu.getBoundingClientRect ? screenRect(menu) : undefined;
      const mw = mr?.width || rect.width;
      const mh = mr?.height || maxH;
      const left = Math.max(8, Math.min(rect.left, vw - mw - 8));
      const top = placeAbove ? Math.max(8, rect.top - mh - 2) : Math.max(8, Math.min(vh - mh - 8, rect.bottom + 2));
      menu.style.left = Math.round(left) + "px";
      menu.style.top = Math.round(top) + "px";
      const onScrollOrResize = (ev) => {
        if (ev?.type === "scroll" && ev.target && menu.contains?.(ev.target)) return;
        close();
      };
      document.addEventListener?.("scroll", onScrollOrResize, true);
      win.addEventListener?.("resize", onScrollOrResize);
      cleanupLayer = () => {
        document.removeEventListener?.("scroll", onScrollOrResize, true);
        win.removeEventListener?.("resize", onScrollOrResize);
      };
    };
    const close = () => {
      clearDetachedLayer();
      root.classList.remove("open");
      trigger.setAttribute("aria-expanded", "false");
      if (OPEN_SELECT_BY_DOC.get(document)?.root === root) {
        OPEN_SELECT_BY_DOC.delete(document);
      }
    };
    const open = () => {
      if (select.disabled) return;
      closeOpenSelect(document, root);
      sync();
      root.classList.add("open");
      trigger.setAttribute("aria-expanded", "true");
      OPEN_SELECT_BY_DOC.set(document, { root, trigger, close });
      placeDetachedLayer();
    };
    const toggle = () => {
      if (root.classList.contains("open")) {
        const fromMenu = menu.contains?.(document.activeElement);
        close();
        if (fromMenu) trigger.focus?.();
      } else {
        open();
      }
    };
    const commit = (option) => {
      if (option.disabled) return;
      select.value = option.value;
      select.dispatchEvent(makeChangeEvent(select));
      sync();
      close();
      trigger.focus?.();
    };
    const rebuild = () => {
      menu.replaceChildren();
      options.length = 0;
      optParents.length = 0;
      optValues.length = 0;
      optTexts.length = 0;
      optDisabled.length = 0;
      groupNodes.length = 0;
      groupLabels.length = 0;
      groupOptionOffsets.length = 0;
      optionByValue.clear();
      rowByValue.clear();
      selectedRow = null;
      lastValueText = null;
      lastAriaLabel = null;
      appendMenuRows(document, menu, select, commit, options, optionByValue, rowByValue);
      let snapOptIdx = 0;
      for (const child of select.children) {
        if (child.tagName === "OPTGROUP") {
          groupNodes.push(child);
          groupLabels.push(child.label || child.getAttribute("label") || "");
          groupOptionOffsets.push(snapOptIdx);
          for (const opt of child.children) {
            optParents.push(child);
            optValues.push(opt.value);
            optTexts.push(opt.textContent || "");
            optDisabled.push(Boolean(opt.disabled));
            snapOptIdx += 1;
          }
        } else if (child.tagName === "OPTION") {
          optParents.push(select);
          optValues.push(child.value);
          optTexts.push(child.textContent || "");
          optDisabled.push(Boolean(child.disabled));
          snapOptIdx += 1;
        }
      }
      sizer.replaceChildren(
        ...options.map((option) => {
          const choice = el(document, "span");
          choice.textContent = (option.textContent || "").trim();
          return choice;
        }),
      );
      for (const row of rowByValue.values()) {
        row.classList.remove("selected");
        row.setAttribute("aria-selected", "false");
      }
      sync();
    };

    trigger.addEventListener("mousedown", (event) => {
      if (select.classList?.contains("base-cell-select")) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      toggle();
    });
    trigger.addEventListener("dblclick", (event) => {
      if (select.classList?.contains("base-cell-select")) return;
      close();
      const MouseEventCtor = host.MouseEvent;
      const dbl = typeof MouseEventCtor === "function"
        ? new MouseEventCtor("dblclick", { bubbles: true, cancelable: true })
        : { type: "dblclick", bubbles: true, cancelable: true, target: select };
      select.dispatchEvent(dbl);
      event.preventDefault?.();
      event.stopPropagation?.();
    });
    root.addEventListener("keydown", (event) => onKeydown(event, { root, trigger, menu, select, options, rowByValue, close, toggle, sync }));
    select.addEventListener("change", sync);
    if (typeof host.MutationObserver === "function") {
      new host.MutationObserver(() => {
        if (optionsChanged()) rebuild();
        else sync();
      }).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "label", "aria-label", "title"] });
    }
    observeValue(select, sync);
    rebuild();
    ENHANCED.set(select, { root, sync, rebuild, optionsChanged, open, toggle });
  }

  function stepEdgeSelection(select, options, toEnd) {
    const ordered = toEnd ? [...options].reverse() : options;
    const hit = ordered.find((option) => !option.disabled);
    if (hit) select.value = hit.value;
  }

  function onKeydown(event, ctl) {
    const { root, trigger, menu, select, options, rowByValue, close, toggle, sync } = ctl;
    if (select.disabled) return;
    if (event.key === "Escape") {
      if (!root.classList.contains("open")) return;
      close();
      trigger?.focus?.();
      event.preventDefault?.();
      event.stopPropagation?.();
    } else if (event.key === "Enter" || event.key === " ") {
      toggle();
      event.preventDefault?.();
    } else if (KEY_STEP[event.key] || event.key === "Home" || event.key === "End") {
      if (KEY_STEP[event.key]) stepSelection(select, options, KEY_STEP[event.key]);
      else stepEdgeSelection(select, options, event.key === "End");
      select.dispatchEvent(makeChangeEvent(select));
      sync();
      if (root.classList.contains("open") || menu.contains?.(event.target)) {
        rowByValue.get(select.value)?.focus?.();
      }
      event.preventDefault?.();
    }
  }

  function enhanceCustomSelects(document, scope) {
    for (const select of (scope || document).querySelectorAll(SELECT_SELECTOR)) enhanceCustomSelect(document, select);
  }

  function syncCustomSelect(select, opts) {
    const entry = ENHANCED.get(select);
    if (!entry) return;
    if (opts?.rebuild || entry.optionsChanged?.()) entry.rebuild();
    else entry.sync();
  }

  function openCustomSelect(select) {
    ENHANCED.get(select)?.open?.();
  }

  function toggleCustomSelect(select) {
    ENHANCED.get(select)?.toggle?.();
  }

  host.__CONSORSOFFICE_CUSTOM_SELECT__ = { enhanceCustomSelects, syncCustomSelect, openCustomSelect, toggleCustomSelect, closeOpenIn };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
