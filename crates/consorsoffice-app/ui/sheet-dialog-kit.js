(function (host) {
  "use strict";

  // Small helpers the sheet rule dialogs share (PD-171): field access by id, change events a
  // custom-select follows, opening and closing a `<dialog>`, and the selection as an `sqref`.
  const DOCKED_DIALOG_IDS = Object.freeze([
    "doc-select-dialog",
    "sheet-select-dialog",
    "doc-styles-dialog",
    "outline-dialog",
    "slide-anim-dialog",
    "a11y-check-dialog",
    "slide-select-dialog",
    "slide-comments-dialog",
    "sheet-watch-dialog",
  ]);
  const DOCKED_DIALOG_SET = new Set(DOCKED_DIALOG_IDS);
  const DOCKED_ESC_BOUND = new WeakSet();
  const RIGHT_DOCK_RESIZE_BOUND = new WeakSet();
  const RIGHT_FLEX_PANES = Object.freeze([
    ["eo-copilot-shell", 320],
    ["print-preview-pane", 420],
    ["pages-inspector", 240],
    ["doc-review-pane", 240],
  ]);

  function isHorizontalReviewPane(el) {
    return el?.id === "doc-review-pane" && el.dataset?.eoReviewOrient === "horizontal";
  }

  function measureRightPaneWidth(el, fallbackWidth) {
    if (!el || el.hidden || el.closest?.("[hidden]") || isHorizontalReviewPane(el)) return 0;
    const rectW = typeof el.getBoundingClientRect === "function" ? Number(el.getBoundingClientRect()?.width) || 0 : 0;
    if (rectW > 0) return rectW;
    const offsetW = Number(el.offsetWidth) || 0;
    if (offsetW > 0) return offsetW;
    const inlineVar = parseFloat(el.style?.getPropertyValue?.("--copilot-width") || "");
    if (Number.isFinite(inlineVar) && inlineVar > 0) return inlineVar;
    return fallbackWidth;
  }

  function syncRightDockOffset(doc = host.document) {
    const root = doc?.documentElement;
    if (!root?.style?.setProperty) return 0;
    const shown = [];
    for (const [id, fallback] of RIGHT_FLEX_PANES) {
      const el = doc.getElementById?.(id);
      if (!el || el.hidden || el.closest?.("[hidden]") || isHorizontalReviewPane(el)) continue;
      shown.push([el, fallback]);
    }
    const reviewOpen = shown.some(([el]) => el.id === "doc-review-pane");
    const copilotOpen = shown.some(([el]) => el.id === "eo-copilot-shell");
    const dense = shown.length > 1;
    if (dense) root.setAttribute?.("data-eo-right-dock-dense", "true");
    else root.removeAttribute?.("data-eo-right-dock-dense");
    let sideWidth = 260;
    if (dense) {
      const grid = doc.querySelector?.(".doc-studio-grid");
      const gridWidth = Number(grid?.clientWidth) || 0;
      const thumbsOpen = Boolean(doc.querySelector?.("#pages-thumbs:not([hidden])"));
      const rulerHidden = doc.getElementById?.("app")?.dataset?.docRuler === "hidden";
      const overhead = (thumbsOpen ? 148 : 0) + (rulerHidden ? 0 : 20);
      if (reviewOpen && !copilotOpen) {
        const fit = gridWidth > 0 ? Math.floor((gridWidth - overhead - 794) / 2) : 220;
        sideWidth = Math.max(128, Math.min(220, fit));
      } else if (reviewOpen) {
        const fit = gridWidth > 0 ? Math.floor((gridWidth - overhead) * 0.24) : 220;
        sideWidth = Math.max(150, Math.min(220, fit));
      } else {
        const fit = gridWidth > 0 ? Math.floor((gridWidth - overhead) * 0.28) : 240;
        sideWidth = Math.max(232, Math.min(248, fit));
      }
      if (gridWidth > 0) {
        const fitMax = Math.floor((gridWidth - overhead - 48) / 2);
        if (fitMax > 0) sideWidth = Math.min(sideWidth, Math.max(80, fitMax));
      }
    }
    root.style.setProperty("--doc-side-width", `${sideWidth}px`);
    if (dense && sideWidth <= 228) root.setAttribute?.("data-eo-side-compact", "true");
    else root.removeAttribute?.("data-eo-side-compact");
    if (dense && sideWidth <= 180) root.setAttribute?.("data-eo-side-tight", "true");
    else root.removeAttribute?.("data-eo-side-tight");
    let total = 0;
    for (const [el, fallback] of shown) total += measureRightPaneWidth(el, fallback);
    const px = Math.max(0, Math.round(total));
    root.style.setProperty("--right-dock-offset", `${px}px`);
    return px;
  }

  function ensureResizeOffsetSync(doc = host.document) {
    const win = doc?.defaultView || host;
    if (!win || typeof win.addEventListener !== "function" || RIGHT_DOCK_RESIZE_BOUND.has(win)) return;
    RIGHT_DOCK_RESIZE_BOUND.add(win);
    win.addEventListener("resize", () => syncRightDockOffset(doc));
  }

  function hasForegroundModal(doc = host.document) {
    return Array.from(doc?.querySelectorAll?.("dialog") || []).some(
      (dlg) => dlg.open && !DOCKED_DIALOG_SET.has(dlg.id) && !dlg.classList?.contains?.("find-dialog"),
    );
  }

  function closeDockedNode(dlg) {
    if (!dlg?.open) return;
    if (typeof dlg.close === "function") dlg.close();
    else {
      dlg.open = false;
      dlg.removeAttribute?.("open");
    }
  }

  function closeAllDocked(exceptId = null, doc = host.document) {
    for (const id of DOCKED_DIALOG_IDS) {
      if (id === exceptId) continue;
      closeDockedNode(doc?.getElementById?.(id));
    }
  }

  const DOCKED_MODULE_GUARD = Object.freeze({
    "doc-select-dialog": "DOC",
    "doc-styles-dialog": "DOC",
    "sheet-select-dialog": "SHEET",
    "sheet-watch-dialog": "SHEET",
    "slide-select-dialog": "SLIDE",
    "slide-comments-dialog": "SLIDE",
    "slide-anim-dialog": "SLIDE",
  });

  function bindDockedEscape(id, doc = host.document, onClose = null) {
    const dlg = doc?.getElementById?.(id);
    if (!dlg || DOCKED_ESC_BOUND.has(dlg)) return;
    DOCKED_ESC_BOUND.add(dlg);
    const onEsc = (ev) => {
      if (ev.key !== "Escape" || ev.defaultPrevented || ev.isComposing) return;
      if (!dlg.open || hasForegroundModal(doc)) return;
      const ownerMod = DOCKED_MODULE_GUARD[id];
      const activeMod = doc.getElementById?.("app")?.dataset?.module;
      if (ownerMod && activeMod && activeMod !== ownerMod) return;
      if (doc.querySelector?.(".custom-select.open, .sb-hl-palette:not([hidden])")) return;
      const win = doc.defaultView || globalThis;
      const isDocked = Boolean(win.__CONSORSOFFICE_DOCKED_PANELS__?.has?.(dlg.id));
      const inInput = doc.activeElement && dlg.contains?.(doc.activeElement) && doc.activeElement.tagName === "INPUT";
      if (inInput && (!isDocked || doc.activeElement.classList?.contains?.("slide-select-edit"))) return;
      ev.preventDefault?.();
      if (typeof onClose === "function") onClose(dlg);
      else closeDockedNode(dlg);
    };
    doc.addEventListener("keydown", onEsc);
    if (host && host !== doc && typeof host.addEventListener === "function") {
      host.addEventListener("keydown", onEsc);
    }
  }

  function openDocked(id, doc = host.document, onClose = null) {
    host.__CONSORSOFFICE_CLOSE_MENUS__?.(doc);
    closeAllDocked(id, doc);
    const dlg = host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.(id, doc) || doc?.getElementById?.(id);
    if (!dlg) return null;
    if (typeof dlg.show === "function") {
      if (!dlg.open) dlg.show();
    } else {
      dlg.setAttribute("open", "");
    }
    bindDockedEscape(id, doc, onClose);
    ensureResizeOffsetSync(doc);
    syncRightDockOffset(doc);
    return dlg;
  }

  host.__CONSORSOFFICE_DOCKED_PANELS__ = Object.freeze({
    IDS: DOCKED_DIALOG_IDS,
    has: (id) => DOCKED_DIALOG_SET.has(id),
    hasForegroundModal,
    closeAllDocked,
    openDocked,
    bindDockedEscape,
    syncRightDockOffset,
  });

  function createDialogKit(document) {
    const $ = (id) => document.getElementById(id);
    const val = (id) => $(id)?.value ?? "";
    const checked = (id) => Boolean($(id)?.checked);
    // The chip of a colour field shows its value.
    function paintChip(input) {
      const chip = input.parentElement?.querySelector?.(".dialog-swatch-chip");
      chip?.style?.setProperty("--dialog-swatch", input.value || "");
    }

    const setVal = (id, v) => {
      const el = $(id);
      if (!el) return;
      el.value = v;
      if (el.type === "color") paintChip(el);
    };

    // Colour fields use the shell's palette popup (color-picker.js), not a visible native input.
    function bindColors(ids) {
      const picker = host.__CONSORSOFFICE_COLOR_PICKER__;
      for (const id of ids) {
        const hostEl = $(id + "-host");
        const input = $(id);
        if (!hostEl || !input) continue;
        picker?.setupColorPicker(hostEl, (color) => {
          if (color) paintChip(input);
        });
        paintChip(input);
      }
    }
    const setChecked = (id, v) => {
      const el = $(id);
      if (el) el.checked = Boolean(v);
    };

    // A custom-select wraps each native select and follows its `change` events, so every
    // programmatic change fires one.
    function fireChange(el) {
      const EventCtor = document.defaultView?.Event || host.Event;
      el.dispatchEvent(
        typeof EventCtor === "function"
          ? new EventCtor("change", { bubbles: true })
          : { type: "change", target: el, bubbles: true }
      );
    }

    function setSelect(id, v) {
      const el = $(id);
      if (!el) return;
      el.value = v;
      fireChange(el);
    }

    function restoreDialogFocus(dlg) {
      const returnTo = dlg._eoFocusReturn || null;
      delete dlg._eoFocusReturn;
      const active = document.activeElement;
      const lost = !active
        || active === document.body
        || active === document.documentElement
        || dlg.contains(active)
        || Boolean(active.closest?.("dialog:not([open])"));
      if (!lost) return;
      const usable = returnTo
        && returnTo.isConnected !== false
        && returnTo.hidden !== true
        && typeof returnTo.focus === "function"
        && !returnTo.closest?.("dialog:not([open])");
      if (usable) {
        returnTo.focus();
        return;
      }
      if (active && active !== document.body && typeof active.blur === "function") active.blur();
    }

    function openDialog(id) {
      // Snapshot the live #doc-editor selection before menu teardown or showModal() shifts focus
      // ahead of coalesced async selectionchange delivery.
      host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__?.rememberRange?.();
      host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
      const dlg = host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.(id, document) || $(id);
      if (!dlg) return null;
      const focused = document.activeElement;
      const opener = focused && (focused === document.body || focused === document.documentElement)
        ? document.querySelector("#eo-ribbon-tab-body .eo-ribbon-btn:focus, #eo-ribbon-tabs .eo-ribbon-tab[aria-selected='true']")
        : focused;
      if (opener && opener !== document.body && opener !== document.documentElement && !dlg.contains(opener)) {
        dlg._eoFocusReturn = opener;
      }
      if (!dlg._eoFocusReturnBound) {
        dlg._eoFocusReturnBound = true;
        dlg.addEventListener?.("close", () => restoreDialogFocus(dlg));
      }
      if (typeof dlg.showModal === "function") {
        if (!dlg.open) dlg.showModal();
      } else {
        dlg.setAttribute("open", "");
      }
      return dlg;
    }

    function closeDialog(id) {
      const dlg = $(id);
      if (!dlg) return;
      if (typeof dlg.close === "function") dlg.close();
      else dlg.removeAttribute("open");
      restoreDialogFocus(dlg);
    }

    // Opens `#<id>` and resolves what `valueOf` answers when the button `okId` is pressed, or null when
    // the dialog closes any other way (the close buttons, Escape). `ready` runs once it is open.
    function modal(id, okId, valueOf, bindExtra, ready) {
      const dialog = host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.(id, document) || $(id);
      const ok = $(okId);
      return new Promise((resolve) => {
        let settled = false;
        const unbind = bindExtra ? bindExtra(finish) : () => {};
        const closers = Array.from(dialog.querySelectorAll("[data-dialog-close]"));
        function finish(value) {
          if (settled) return;
          settled = true;
          ok.removeEventListener("click", onOk);
          closers.forEach((closer) => closer.removeEventListener("click", onCancel));
          dialog.removeEventListener("close", onCancel);
          unbind();
          closeDialog(id);
          resolve(value);
        }
        const onOk = () => finish(valueOf());
        const onCancel = () => finish(null);
        ok.addEventListener("click", onOk);
        closers.forEach((closer) => closer.addEventListener("click", onCancel));
        dialog.addEventListener("close", onCancel);
        openDialog(id);
        ready?.();
      });
    }

    const optionsOf = (el) => [...el.querySelectorAll("option")];

    function fillOptions(id, pairs) {
      const el = $(id);
      if (!el || optionsOf(el).length > 0) return;
      for (const [value, label] of pairs) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        el.appendChild(opt);
      }
    }

    function note(id, text) {
      const el = $(id);
      if (el) el.textContent = text;
    }

    const openDockedDialog = (id, onClose = null) => openDocked(id, document, onClose);
    const bindDockedDialogEscape = (id, onClose = null) => bindDockedEscape(id, document, onClose);
    const closeAllDockedDialogs = (exceptId = null) => closeAllDocked(exceptId, document);
    const isForegroundModalOpen = () => hasForegroundModal(document);

    return {
      $, val, checked, setVal, setChecked, bindColors, fireChange, setSelect,
      openDialog, closeDialog, openDockedDialog, closeAllDockedDialogs, bindDockedDialogEscape, isForegroundModalOpen,
      modal, optionsOf, fillOptions, note,
    };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__ = createDialogKit;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
