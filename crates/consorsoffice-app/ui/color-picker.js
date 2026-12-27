(function (host) {
  "use strict";

  // Colour picker of the style bar (PD-098, PD-166): a palette popup with the recent colours and a
  // hidden native `<input type="color">` for "other colour", in place of the visible native input.
  //
  // Reference implementation: the reference app `apps/studio-host/src/ui/color-picker.ts` and
  // `ui/toolbar-popup.ts` (MIT, Copyright (c) 2025-2026 Edward Kim; see THIRD_PARTY_NOTICES.md): the
  // same palette rows, class names (`sb-hl-palette`, `sb-hl-swatch`; the picker-specific ones use the `eo-` prefix), recent-colour
  // list (7 entries, merged with what other windows stored) and popup behaviour (outside press and
  // focus move close it, Esc closes and returns focus to the button, ArrowDown on the button opens it
  // and focuses the first swatch). TypeScript rewritten as JavaScript. The storage key is this app's
  // own, and the stale-document guard for the native chooser is left out because one window edits
  // one document (PD-088).

  const RECENT_KEY = "consorsoffice.recent-text-colors";
  const RECENT_LIMIT = 7;
  const HEX_COLOR = /^#[0-9a-f]{6}$/i;
  const GRAY_ROW = ["#000000", "#404040", "#808080", "#c0c0c0", "#e0e0e0", "#f0f0f0", "#ffffff"];
  const PALETTE_ROWS = [
    ["#ff0000", "#ff8000", "#ffff00", "#80ff00", "#00ff00", "#00ff80", "#00ffff"],
    ["#0080ff", "#0000ff", "#8000ff", "#ff00ff", "#ff0080", "#c0c0c0", "#808080"],
    ["#ff9999", "#ffcc99", "#ffff99", "#ccff99", "#99ff99", "#99ffcc", "#99ffff"],
    ["#99ccff", "#9999ff", "#cc99ff", "#ff99ff", "#ff99cc", "#e0e0e0", "#404040"],
    ["#cc0000", "#cc6600", "#cccc00", "#66cc00", "#00cc00", "#00cc66", "#00cccc"],
    ["#0066cc", "#0000cc", "#6600cc", "#cc00cc", "#cc0066", "#999999", "#000000"],
  ];

  const VIEWPORT_MARGIN = 4;
  const POPUP_GAP = 2;

  const ACTIVE_POPUP = new WeakMap();
  const OBSERVED_DOCS = new WeakSet();

  function makeButton(document, label, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }

  function hydrateMoreColorsButton(document, button) {
    if (!button || button.querySelector?.("[data-icon='color-wheel-palette']")) return;
    const icon = document.createElement("span");
    icon.className = "eo-icon";
    icon.dataset.icon = "color-wheel-palette";
    icon.setAttribute("aria-hidden", "true");
    host.__CONSORSOFFICE_ICONS__?.setIcon?.(document, icon, "color-wheel-palette");
    button.insertBefore(icon, button.firstChild);
    delete button.dataset.lazyMoreColor;
  }

  function makeMoreColorsButton(document, onClick, hydrateNow = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "다른 색…";
    if (hydrateNow) hydrateMoreColorsButton(document, button);
    else button.dataset.lazyMoreColor = "1";
    button.addEventListener("click", onClick);
    return button;
  }

  function makeSwatch(document, color, onSelect) {
    const swatch = makeButton(document, "", () => onSelect(color));
    swatch.className = "sb-hl-swatch";
    swatch.style.background = color;
    swatch.setAttribute("aria-label", color);
    swatch.title = color;
    return swatch;
  }

  function makeRow(document, colors, onSelect) {
    const row = document.createElement("div");
    row.className = "sb-hl-palette-row";
    for (const color of colors) row.appendChild(makeSwatch(document, color, onSelect));
    return row;
  }

  function readRecent(key) {
    try {
      const storage = host.localStorage;
      const raw = storage.getItem(key);
      const saved = JSON.parse(raw || "[]");
      if (!Array.isArray(saved)) return [];
      const colors = saved.filter((c) => typeof c === "string" && HEX_COLOR.test(c)).map((c) => c.toLowerCase());
      return [...new Set(colors)].slice(0, RECENT_LIMIT);
    } catch {
      return [];
    }
  }

  // Returns the function that records a chosen colour in the list stored under `key`.
  function appendRecentColors(document, panel, onSelect, key) {
    const recent = document.createElement("div");
    recent.className = "eo-recent-colors";
    const label = document.createElement("div");
    label.textContent = "최근에 사용한 색";
    const row = document.createElement("div");
    row.className = "sb-hl-palette-row";
    recent.appendChild(label);
    recent.appendChild(row);
    panel.appendChild(recent);
    let colors = readRecent(key);
    let hasUnsaved = false;
    const render = () => {
      row.replaceChildren(...colors.map((color) => makeSwatch(document, color, onSelect)));
      if (colors.length === 0) row.textContent = "아직 없음";
    };
    render();
    return (color) => {
      // Other windows' choices merge in unless an earlier save failed and memory is ahead.
      const shared = hasUnsaved ? [] : readRecent(key);
      colors = [...new Set([color, ...shared, ...colors])].slice(0, RECENT_LIMIT);
      try {
        host.localStorage.setItem(key, JSON.stringify(colors));
        hasUnsaved = false;
      } catch {
        hasUnsaved = true;
      }
      render();
    };
  }

  function isInactivePopupHost(document, hostEl) {
    if (!hostEl || hostEl.isConnected === false) return true;
    const ownDialog = hostEl.closest?.("dialog");
    if (ownDialog && !ownDialog.open) return true;
    const docked = host.__CONSORSOFFICE_DOCKED_PANELS__;
    const openModals = Array.from(document.querySelectorAll?.("dialog") || []).filter(
      (dlg) => dlg.open && !dlg.classList?.contains?.("find-dialog") && dlg.id !== "sheet-watch-dialog" && !docked?.has?.(dlg.id)
    );
    return openModals.length > 0 && !openModals.some((dlg) => dlg.contains?.(hostEl));
  }

  function closePopupIn(container) {
    const document = container?.ownerDocument || container;
    if (!document) return;
    const active = ACTIVE_POPUP.get(document);
    if (!active) return;
    if (!container?.ownerDocument || container.contains?.(active.host) || active.host.isConnected === false) {
      active.close();
    }
  }

  // One set of document listeners tracks the single open popup.
  function observePopups(document) {
    if (OBSERVED_DOCS.has(document)) return;
    OBSERVED_DOCS.add(document);
    const closeOutside = (event) => {
      const active = ACTIVE_POPUP.get(document);
      if (active && !active.host.contains(event.target)) active.close();
    };
    document.addEventListener("mousedown", closeOutside, true);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", (event) => {
      const active = ACTIVE_POPUP.get(document);
      if (event.key !== "Escape" || !active) return;
      if (isInactivePopupHost(document, active.host)) {
        active.close();
        return;
      }
      event.stopPropagation?.();
      event.preventDefault?.();
      active.close();
      active.button.focus();
    }, true);
    document.addEventListener("close", (event) => {
      const active = ACTIVE_POPUP.get(document);
      if (active && event.target?.contains?.(active.host)) active.close();
    }, true);
  }

  // Fixed position under the button, flipped above it when the panel would pass the bottom edge and
  // clamped to the window sides. Reference: rhwp-studio `ui/toolbar.ts:505-510` (popup placed from
  // the button's `getBoundingClientRect`) and `:808-810` (clamped to `window.innerWidth/innerHeight`).
  function placePanel(anchor, size, viewport) {
    const below = anchor.bottom + POPUP_GAP;
    const flipped = below + size.height > viewport.height ? anchor.top - POPUP_GAP - size.height : below;
    const maxLeft = viewport.width - size.width - VIEWPORT_MARGIN;
    return {
      left: Math.max(VIEWPORT_MARGIN, Math.min(anchor.left, maxLeft)),
      top: Math.max(VIEWPORT_MARGIN, flipped),
    };
  }

  // A `popover` panel sits in the top layer, so a dialog's overflow cannot clip it.
  function showPanel(button, panel) {
    panel.showPopover?.();
    const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect(node) ?? node.getBoundingClientRect();
    const size = screenRect(panel);
    const pos = placePanel(screenRect(button), size, { width: host.innerWidth, height: host.innerHeight });
    panel.style.left = `${pos.left}px`;
    panel.style.top = `${pos.top}px`;
  }

  function createPopup(document, hostEl, button, panel) {
    observePopups(document);
    panel.setAttribute("popover", "manual");
    let shown = false;
    const setOpen = (open) => {
      if (shown && !open) panel.hidePopover?.();
      panel.hidden = !open;
      shown = open;
      if (open) showPanel(button, panel);
      hostEl.classList.toggle("open", open);
      button.setAttribute("aria-expanded", String(open));
    };
    const close = () => {
      setOpen(false);
      if (ACTIVE_POPUP.get(document)?.host === hostEl) ACTIVE_POPUP.delete(document);
    };
    const open = () => {
      if (button.disabled) return;
      ACTIVE_POPUP.get(document)?.close();
      for (const el of panel.querySelectorAll("[data-lazy-more-color]")) {
        hydrateMoreColorsButton(document, el);
      }
      setOpen(true);
      ACTIVE_POPUP.set(document, { host: hostEl, button, close });
    };
    close();
    return { open, close, toggle: () => (panel.hidden ? open() : close()) };
  }

  // The palette of the style bar as the body of a menu panel (the sheet tab menu's `탭 색`): the gray row and the
  // colour rows, the button that removes the colour (`clearLabel`) and `다른 색...`, which opens `input` (a
  // `<input type="color">`) whose `change` the caller listens to. `onSelect(color)` gets "#rrggbb" or "" for the
  // removing button; `current` ("rrggbb") marks the swatch that is in use. Replaces what the panel held.
  function fillMenuPalette(panel, { onSelect, input, current = "", clearLabel = "색 없음" }) {
    const document = panel.ownerDocument;
    panel.replaceChildren();
    const mark = (row) => {
      for (const swatch of row.children) swatch.classList.toggle("selected", swatch.title.slice(1) === current);
      return row;
    };
    for (const colors of [GRAY_ROW, ...PALETTE_ROWS]) panel.appendChild(mark(makeRow(document, colors, onSelect)));
    const actions = document.createElement("div");
    actions.className = "sb-hl-palette-actions";
    actions.appendChild(makeButton(document, clearLabel, () => onSelect("")));
    actions.appendChild(makeMoreColorsButton(document, () => input.click(), true));
    panel.appendChild(actions);
  }

  const SETUP_HOSTS = new WeakSet();
  const OBSERVED_INPUTS = new WeakSet();

  function observeValue(input, onChange) {
    if (!input || OBSERVED_INPUTS.has(input)) return;
    OBSERVED_INPUTS.add(input);
    let proto = Object.getPrototypeOf(input);
    let descriptor = null;
    while (proto && !descriptor) {
      descriptor = Object.getOwnPropertyDescriptor(proto, "value");
      proto = Object.getPrototypeOf(proto);
    }
    if (!descriptor?.get || !descriptor?.set) return;
    Object.defineProperty(input, "value", {
      configurable: true,
      get() {
        return descriptor.get.call(input);
      },
      set(next) {
        descriptor.set.call(input, next);
        onChange();
      },
    });
  }

  function syncDialogSwatchChip(hostEl, input) {
    const chip = hostEl?.querySelector?.(".dialog-swatch-chip");
    if (chip && input) chip.style.setProperty("--dialog-swatch", input.value || "#000000");
  }

  // `hostEl` holds the toggle button (`[data-color-toggle]`), the native input and the palette
  // panel (`.sb-hl-palette`). `onSelect(color)` gets "#rrggbb", or "" for "색 없음" (`options.clear`).
  // `options.remember` keeps the recent-colour row (stored under `options.recentKey`, the shared text-colour
  // key by default); `options.clearLabel` names the button that sends "" (default "색 없음").
  function setupColorPicker(hostEl, onSelect, options = {}) {
    if (!hostEl) return null;
    const document = hostEl.ownerDocument;
    const button = hostEl.querySelector("[data-color-toggle]");
    const input = hostEl.querySelector("input");
    const panel = hostEl.querySelector(".sb-hl-palette");
    if (!button || !input || !panel) return null;
    if (SETUP_HOSTS.has(hostEl)) {
      if (!hostEl.querySelector(".dialog-swatch-text")) syncDialogSwatchChip(hostEl, input);
      return null;
    }
    SETUP_HOSTS.add(hostEl);
    input.tabIndex = -1;
    input.setAttribute("tabindex", "-1");
    input.classList.add("eo-color-input");
    input.setAttribute("aria-hidden", "true");
    panel.classList.add("eo-color-palette");
    panel.setAttribute("role", "group");
    const cleanLabel = (raw) => String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
    const panelLabel = cleanLabel(button.title) || cleanLabel(button.getAttribute("aria-label")) || cleanLabel(input.getAttribute("aria-label"));
    if (panelLabel) panel.setAttribute("aria-label", panelLabel);
    else panel.removeAttribute("aria-label");
    if (panel.id) button.setAttribute("aria-controls", panel.id);
    else button.removeAttribute("aria-controls");
    const popup = createPopup(document, hostEl, button, panel);
    const hasAutoLabel = Boolean(hostEl.querySelector(".dialog-swatch-text"));
    const syncChip = () => syncDialogSwatchChip(hostEl, input);
    if (!hasAutoLabel) syncChip();
    observeValue(input, syncChip);
    input.addEventListener("input", syncChip);
    let remember = null;
    let internalEmit = false;
    const applyColor = (color, fromNativeChange = false) => {
      remember?.(color);
      if (input.value !== color) input.value = color;
      else syncChip();
      popup.close();
      onSelect?.(color);
      if (!fromNativeChange && options.emitEvents) {
        internalEmit = true;
        try {
          const evCtor = typeof host.Event === "function" ? host.Event : null;
          input.dispatchEvent(evCtor ? new evCtor("input", { bubbles: true }) : { type: "input", bubbles: true });
          input.dispatchEvent(evCtor ? new evCtor("change", { bubbles: true }) : { type: "change", bubbles: true });
        } finally {
          internalEmit = false;
        }
      }
    };
    const themeColors = typeof options.themeColors === "function" ? options.themeColors() : options.themeColors;
    if (Array.isArray(themeColors) && themeColors.length > 0) {
      const theme = document.createElement("div");
      theme.className = "eo-theme-colors eo-recent-colors";
      const label = document.createElement("div");
      label.textContent = "테마 색";
      const row = document.createElement("div");
      row.className = "sb-hl-palette-row";
      for (const raw of themeColors) {
        const hex = String(raw ?? "").trim();
        const color = /^#?[0-9a-f]{6}$/i.test(hex) ? (hex.startsWith("#") ? hex : "#" + hex) : "";
        if (color) row.appendChild(makeSwatch(document, color.toLowerCase(), applyColor));
      }
      if (row.children.length > 0) {
        theme.appendChild(label);
        theme.appendChild(row);
        panel.appendChild(theme);
      }
    }
    for (const colors of [GRAY_ROW, ...PALETTE_ROWS]) panel.appendChild(makeRow(document, colors, applyColor));
    if (options.remember) remember = appendRecentColors(document, panel, applyColor, options.recentKey || RECENT_KEY);
    const actions = document.createElement("div");
    actions.className = "sb-hl-palette-actions";
    if (options.clear) {
      actions.appendChild(makeButton(document, options.clearLabel || "색 없음", () => {
        popup.close();
        onSelect?.("");
      }));
    }
    if (typeof options.onMoreColors === "function") {
      actions.appendChild(makeMoreColorsButton(document, () => {
        popup.close();
        options.onMoreColors(input);
      }));
    } else {
      actions.appendChild(makeMoreColorsButton(document, () => input.click()));
    }
    panel.appendChild(actions);
    // Keeps the editor selection: pressing the picker must not move focus out of the document.
    hostEl.addEventListener("mousedown", (event) => event.preventDefault?.());
    button.addEventListener("click", popup.toggle);
    // The native chooser can commit several times while its window stays open; each commit counts.
    input.addEventListener("change", () => {
      if (internalEmit) return;
      syncChip();
      applyColor(input.value, true);
    });
    button.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      popup.open();
      panel.querySelector("button")?.focus?.();
    });
    return { open: popup.open, close: popup.close };
  }

  function enhanceDialogColorPickers(root) {
    if (!root?.querySelectorAll) return;
    for (const hostEl of root.querySelectorAll('.dialog-color-host[data-color-auto="1"]')) {
      setupColorPicker(hostEl, null, { emitEvents: true });
    }
  }

  host.__CONSORSOFFICE_COLOR_PICKER__ = { setupColorPicker, enhanceDialogColorPickers, fillMenuPalette, closePopupIn, RECENT_KEY, RECENT_LIMIT, placePanel };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
