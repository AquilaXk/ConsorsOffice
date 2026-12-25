// Clean-room Workbook & Presentation Options (`파일 ▸ 옵션…` for SHEET & SLIDE, PD-493):
// Fail-closed bounds validation, localStorage persistence, and live runtime synchronization.

(function (host) {
  "use strict";

  const SHEET_STORAGE_KEY = "consorsoffice.sheet-options";
  const SLIDE_STORAGE_KEY = "consorsoffice.slide-options";

  const CALC_MODES = new Set(["auto", "autoNoTable", "manual"]);
  const ENTER_DIRS = new Set(["down", "right", "up", "left", "none"]);
  const SHEET_SAVE_FORMATS = new Set(["xlsx", "ods", "csv"]);
  const SLIDE_SAVE_FORMATS = new Set(["pptx", "odp"]);
  const SLIDE_ASPECTS = new Set(["16:9", "4:3"]);

  const SHEET_DEFAULTS = Object.freeze({
    defaultFontSizePt: 11,
    newSheetCount: 1,
    userName: "",
    calcMode: "auto",
    r1c1: false,
    enterMoveDir: "down",
    showGridlines: true,
    showZeros: true,
    autoRecoverMinutes: 10,
    defaultSaveFormat: "xlsx",
  });

  const SLIDE_DEFAULTS = Object.freeze({
    userName: "",
    userInitials: "",
    defaultAspect: "16:9",
    defaultSaveFormat: "pptx",
    autoRecoverMinutes: 10,
    endWithBlackSlide: false,
    maxUndoSteps: 100,
    snapToGuides: true,
    skipTransitionOnBack: false,
  });

  function inRangeInt(val, min, max, fallback) {
    if (typeof val === "number") {
      return Number.isInteger(val) && val >= min && val <= max ? val : fallback;
    }
    if (typeof val !== "string") return fallback;
    const raw = val.trim();
    if (!/^[0-9]+$/.test(raw)) return fallback;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
  }

  function cleanText(raw, maxLen) {
    if (typeof raw !== "string") return "";
    const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
    const chars = [...cleaned];
    return chars.length > maxLen ? "" : chars.join("");
  }

  function normalizeSheetOptions(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
      defaultFontSizePt: inRangeInt(src.defaultFontSizePt, 1, 409, SHEET_DEFAULTS.defaultFontSizePt),
      newSheetCount: inRangeInt(src.newSheetCount, 1, 16, SHEET_DEFAULTS.newSheetCount),
      userName: cleanText(src.userName, 64),
      calcMode: CALC_MODES.has(src.calcMode) ? src.calcMode : SHEET_DEFAULTS.calcMode,
      r1c1: typeof src.r1c1 === "boolean" ? src.r1c1 : SHEET_DEFAULTS.r1c1,
      enterMoveDir: ENTER_DIRS.has(src.enterMoveDir) ? src.enterMoveDir : SHEET_DEFAULTS.enterMoveDir,
      showGridlines: typeof src.showGridlines === "boolean" ? src.showGridlines : SHEET_DEFAULTS.showGridlines,
      showZeros: typeof src.showZeros === "boolean" ? src.showZeros : SHEET_DEFAULTS.showZeros,
      autoRecoverMinutes: inRangeInt(src.autoRecoverMinutes, 1, 120, SHEET_DEFAULTS.autoRecoverMinutes),
      defaultSaveFormat: SHEET_SAVE_FORMATS.has(src.defaultSaveFormat) ? src.defaultSaveFormat : SHEET_DEFAULTS.defaultSaveFormat,
    };
  }

  function normalizeSlideOptions(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
      userName: cleanText(src.userName, 64),
      userInitials: cleanText(src.userInitials, 16),
      defaultAspect: SLIDE_ASPECTS.has(src.defaultAspect) ? src.defaultAspect : SLIDE_DEFAULTS.defaultAspect,
      defaultSaveFormat: SLIDE_SAVE_FORMATS.has(src.defaultSaveFormat) ? src.defaultSaveFormat : SLIDE_DEFAULTS.defaultSaveFormat,
      autoRecoverMinutes: inRangeInt(src.autoRecoverMinutes, 1, 120, SLIDE_DEFAULTS.autoRecoverMinutes),
      endWithBlackSlide: typeof src.endWithBlackSlide === "boolean" ? src.endWithBlackSlide : SLIDE_DEFAULTS.endWithBlackSlide,
      maxUndoSteps: inRangeInt(src.maxUndoSteps, 10, 150, SLIDE_DEFAULTS.maxUndoSteps),
      snapToGuides: typeof src.snapToGuides === "boolean" ? src.snapToGuides : SLIDE_DEFAULTS.snapToGuides,
      skipTransitionOnBack: typeof src.skipTransitionOnBack === "boolean" ? src.skipTransitionOnBack : SLIDE_DEFAULTS.skipTransitionOnBack,
    };
  }

  let sheetCached = null;
  let slideCached = null;
  let runtime = {};
  const boundDialogs = new WeakSet();

  function resolveStorage() {
    try {
      return host.localStorage || null;
    } catch {
      return null;
    }
  }

  function loadJson(key, normalize, defaults) {
    try {
      const storage = resolveStorage();
      const raw = storage?.getItem(key);
      if (!raw) return normalize(defaults);
      const parsed = JSON.parse(raw);
      return normalize(parsed);
    } catch {
      return normalize(defaults);
    }
  }

  function persistJson(key, value) {
    try {
      resolveStorage()?.setItem(key, JSON.stringify(value));
    } catch {}
  }

  function getSheetOptions() {
    if (!sheetCached) sheetCached = loadJson(SHEET_STORAGE_KEY, normalizeSheetOptions, SHEET_DEFAULTS);
    return { ...sheetCached };
  }

  function getSlideOptions() {
    if (!slideCached) slideCached = loadJson(SLIDE_STORAGE_KEY, normalizeSlideOptions, SLIDE_DEFAULTS);
    return { ...slideCached };
  }

  function emitChange(document) {
    const ev = typeof host.CustomEvent === "function"
      ? new host.CustomEvent("eo-doc-options-change")
      : { type: "eo-doc-options-change" };
    document?.dispatchEvent?.(ev);
  }

  function registerRuntime(rt) {
    runtime = rt && typeof rt === "object" ? { ...runtime, ...rt } : runtime;
  }

  function applyBlankSheetCount(opts, document) {
    const store = runtime.getSheetDataStore?.();
    const rowCounts = runtime.getSheetRowCounts?.();
    const sheetController = runtime.getSheetController?.();
    if (!store || !rowCounts) return;
    const keys = Object.keys(store);
    if (keys.length === 1 && keys[0] === "Sheet1" && Object.keys(store.Sheet1 || {}).length === 0 && opts.newSheetCount > 1) {
      const defRows = sheetController?.DEFAULT_SHEET_ROW_COUNT || 100;
      for (let i = 2; i <= opts.newSheetCount; i += 1) {
        const name = "Sheet" + i;
        if (!store[name]) store[name] = Object.create(null);
        if (!rowCounts[name]) rowCounts[name] = defRows;
      }
      host.__CONSORSOFFICE_SHEET_TAB_STRIP__?.render?.({
        document,
        keys: Object.keys(store),
        active: runtime.getActiveSheetName?.() || "Sheet1",
      });
    }
  }

  function applySheetLive(opts, document, { syncCalc = true, syncGrid = true, syncFont = true } = {}) {
    if (syncCalc) {
      host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__?.setMode?.(opts.calcMode, document);
    }
    if (syncFont) {
      const df = host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__;
      if (df) {
        const cur = df.get?.();
        const colPx = df.colPx?.() ?? null;
        const nextFont = opts.defaultFontSizePt === 11 && (!cur || cur.name === "맑은 고딕")
          ? null
          : { name: cur?.name || "맑은 고딕", size: opts.defaultFontSizePt };
        df.set?.(nextFont, colPx, document);
      }
    }
    if (syncGrid) {
      const activeSheet = runtime.getActiveSheetName?.() || "Sheet1";
      host.__CONSORSOFFICE_SHEET_VIEW_STATE__?.setGridShown?.(activeSheet, opts.showGridlines);
    }
    applyBlankSheetCount(opts, document);
    runtime.getSheetController?.()?.refreshDisplayOptions?.();
  }

  function applySlideLive(opts) {
    host.__CONSORSOFFICE_SLIDE_CANVAS__?.setSnapEnabled?.(opts.snapToGuides);
    runtime.getWorkspaceHistory?.()?.enforceStepCaps?.();
    const deck = runtime.getSlideDeckState?.();
    if (Array.isArray(deck) && deck.length === 1) {
      const s = deck[0];
      const untouched = !s.title && !s.lower && !s.notes && !(Array.isArray(s.elements) && s.elements.length > 0);
      if (untouched && s.aspect !== opts.defaultAspect) {
        runtime.getSlideStudio?.()?.setDeckAspect?.(opts.defaultAspect, { recordUndo: false });
      }
    }
  }

  function bindTabGroup(dialog, tabAttr, panelAttr) {
    const tabs = Array.from(dialog.querySelectorAll(`.dialog-tab[${tabAttr}]`));
    const panels = Array.from(dialog.querySelectorAll(`[${panelAttr}]`));
    const activate = (id) => {
      for (const tab of tabs) {
        const active = tab.getAttribute(tabAttr) === id;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
        tab.tabIndex = active ? 0 : -1;
      }
      for (const panel of panels) {
        panel.hidden = panel.getAttribute(panelAttr) !== id;
      }
    };
    tabs.forEach((tab, idx) => {
      tab.addEventListener("click", () => activate(tab.getAttribute(tabAttr)));
      tab.addEventListener("keydown", (ev) => {
        if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
        ev.preventDefault();
        const dir = ev.key === "ArrowRight" ? 1 : -1;
        const next = tabs[(idx + dir + tabs.length) % tabs.length];
        if (!next) return;
        activate(next.getAttribute(tabAttr));
        next.focus?.();
      });
    });
    return activate;
  }

  function bindDialog(document, dialogId, tabAttr, panelAttr, okBtnId, onApply) {
    const dialog = document.getElementById(dialogId);
    if (!dialog) return null;
    if (boundDialogs.has(dialog)) return dialog._eoActivateTab;
    boundDialogs.add(dialog);

    const activateTab = bindTabGroup(dialog, tabAttr, panelAttr);
    dialog._eoActivateTab = activateTab;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);

    dialog.querySelectorAll("[data-dialog-close]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (kit) kit.closeDialog(dialogId);
        else dialog.close?.();
      });
    });

    document.getElementById(okBtnId)?.addEventListener("click", () => {
      onApply();
      if (kit) kit.closeDialog(dialogId);
      else dialog.close?.();
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = "옵션을 저장했습니다";
    });
    return activateTab;
  }

  function syncSheetForm(document, kit) {
    const o = getSheetOptions();
    const activeSheet = runtime.getActiveSheetName?.() || "Sheet1";
    const liveCalc = host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__?.mode?.() || o.calcMode;
    const liveGrid = host.__CONSORSOFFICE_SHEET_VIEW_STATE__?.gridShown?.(activeSheet);
    const liveFont = host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.get?.()?.size;
    kit.setVal("sheet-opt-font-size", String(liveFont || o.defaultFontSizePt));
    kit.setVal("sheet-opt-sheet-count", String(o.newSheetCount));
    kit.setVal("sheet-opt-user-name", o.userName);
    kit.setSelect("sheet-opt-calc-mode", CALC_MODES.has(liveCalc) ? liveCalc : o.calcMode);
    kit.setChecked("sheet-opt-r1c1", o.r1c1);
    kit.setSelect("sheet-opt-enter-dir", o.enterMoveDir);
    kit.setChecked("sheet-opt-gridlines", liveGrid !== undefined ? Boolean(liveGrid) : o.showGridlines);
    kit.setChecked("sheet-opt-show-zeros", o.showZeros);
    kit.setVal("sheet-opt-autorecover-min", String(o.autoRecoverMinutes));
    kit.setSelect("sheet-opt-save-fmt", o.defaultSaveFormat);
  }

  function syncSlideForm(document, kit) {
    const o = getSlideOptions();
    kit.setVal("slide-opt-user-name", o.userName);
    kit.setVal("slide-opt-user-initials", o.userInitials);
    kit.setSelect("slide-opt-aspect", o.defaultAspect);
    kit.setSelect("slide-opt-save-fmt", o.defaultSaveFormat);
    kit.setVal("slide-opt-autorecover-min", String(o.autoRecoverMinutes));
    kit.setChecked("slide-opt-end-black", o.endWithBlackSlide);
    kit.setVal("slide-opt-max-undo", String(o.maxUndoSteps));
    kit.setChecked("slide-opt-snap", o.snapToGuides);
  }

  function openSheetOptions(env) {
    const doc = env?.document || host.document;
    if (!doc) return false;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc);
    if (!kit) return false;
    const activateTab = bindDialog(doc, "sheet-options-dialog", "data-sheet-opt-tab", "data-sheet-opt-panel", "btn-sheet-opt-ok", () => {
      const next = normalizeSheetOptions({
        defaultFontSizePt: kit.val("sheet-opt-font-size"),
        newSheetCount: kit.val("sheet-opt-sheet-count"),
        userName: kit.val("sheet-opt-user-name"),
        calcMode: kit.val("sheet-opt-calc-mode"),
        r1c1: kit.checked("sheet-opt-r1c1"),
        enterMoveDir: kit.val("sheet-opt-enter-dir"),
        showGridlines: kit.checked("sheet-opt-gridlines"),
        showZeros: kit.checked("sheet-opt-show-zeros"),
        autoRecoverMinutes: kit.val("sheet-opt-autorecover-min"),
        defaultSaveFormat: kit.val("sheet-opt-save-fmt"),
      });
      sheetCached = next;
      persistJson(SHEET_STORAGE_KEY, next);
      applySheetLive(next, doc);
      emitChange(doc);
    });
    if (!activateTab) return false;
    syncSheetForm(doc, kit);
    activateTab("general");
    kit.openDialog("sheet-options-dialog");
    doc.getElementById("sheet-opt-font-size")?.focus?.();
    return true;
  }

  function openSlideOptions(env) {
    const doc = env?.document || host.document;
    if (!doc) return false;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc);
    if (!kit) return false;
    const activateTab = bindDialog(doc, "slide-options-dialog", "data-slide-opt-tab", "data-slide-opt-panel", "btn-slide-opt-ok", () => {
      const next = normalizeSlideOptions({
        userName: kit.val("slide-opt-user-name"),
        userInitials: kit.val("slide-opt-user-initials"),
        defaultAspect: kit.val("slide-opt-aspect"),
        defaultSaveFormat: kit.val("slide-opt-save-fmt"),
        autoRecoverMinutes: kit.val("slide-opt-autorecover-min"),
        endWithBlackSlide: kit.checked("slide-opt-end-black"),
        maxUndoSteps: kit.val("slide-opt-max-undo"),
        snapToGuides: kit.checked("slide-opt-snap"),
      });
      slideCached = next;
      persistJson(SLIDE_STORAGE_KEY, next);
      applySlideLive(next);
      emitChange(doc);
    });
    if (!activateTab) return false;
    syncSlideForm(doc, kit);
    activateTab("general");
    kit.openDialog("slide-options-dialog");
    doc.getElementById("slide-opt-user-name")?.focus?.();
    return true;
  }

  function openForModule(env) {
    if (env?.module === "SHEET") return openSheetOptions(env);
    if (env?.module === "SLIDE") return openSlideOptions(env);
    return false;
  }

  function setSheetShowZeros(shown, document = host.document) {
    if (typeof shown !== "boolean") return getSheetOptions().showZeros;
    const next = normalizeSheetOptions({ ...getSheetOptions(), showZeros: shown });
    sheetCached = next;
    persistJson(SHEET_STORAGE_KEY, next);
    runtime.getSheetController?.()?.refreshDisplayOptions?.();
    emitChange(document);
    return next.showZeros;
  }

  function setSlideSkipTransitionOnBack(skip, document = host.document) {
    if (typeof skip !== "boolean") return getSlideOptions().skipTransitionOnBack;
    const next = normalizeSlideOptions({ ...getSlideOptions(), skipTransitionOnBack: skip });
    slideCached = next;
    persistJson(SLIDE_STORAGE_KEY, next);
    emitChange(document);
    return next.skipTransitionOnBack;
  }

  function initBootDefaults(restoredRecord) {
    const doc = host.document;
    if (restoredRecord || !doc) return;
    const sheetOpts = getSheetOptions();
    const hasCustomSheet =
      sheetOpts.defaultFontSizePt !== SHEET_DEFAULTS.defaultFontSizePt ||
      sheetOpts.newSheetCount > 1 ||
      sheetOpts.calcMode !== SHEET_DEFAULTS.calcMode ||
      sheetOpts.showGridlines !== SHEET_DEFAULTS.showGridlines ||
      sheetOpts.r1c1 !== SHEET_DEFAULTS.r1c1 ||
      sheetOpts.showZeros !== SHEET_DEFAULTS.showZeros;
    if (hasCustomSheet) {
      applySheetLive(sheetOpts, doc, {
        syncCalc: sheetOpts.calcMode !== SHEET_DEFAULTS.calcMode,
        syncGrid: sheetOpts.showGridlines !== SHEET_DEFAULTS.showGridlines,
        syncFont: sheetOpts.defaultFontSizePt !== SHEET_DEFAULTS.defaultFontSizePt,
      });
    }
    const slideOpts = getSlideOptions();
    if (slideOpts.defaultAspect !== SLIDE_DEFAULTS.defaultAspect || !slideOpts.snapToGuides) {
      applySlideLive(slideOpts);
    }
  }

  host.__CONSORSOFFICE_OFFICE_OPTIONS__ = Object.freeze({
    SHEET_STORAGE_KEY,
    SLIDE_STORAGE_KEY,
    registerRuntime,
    initBootDefaults,
    openSheetOptions,
    openSlideOptions,
    openForModule,
    getSheetOptions,
    getSlideOptions,
    sheetDefaultFontSizePt: () => getSheetOptions().defaultFontSizePt,
    sheetNewSheetCount: () => getSheetOptions().newSheetCount,
    sheetUserName: () => getSheetOptions().userName,
    sheetCalcMode: () => getSheetOptions().calcMode,
    sheetR1C1: () => getSheetOptions().r1c1,
    sheetEnterDirection: () => getSheetOptions().enterMoveDir,
    sheetShowGridlines: () => getSheetOptions().showGridlines,
    sheetShowZeros: () => getSheetOptions().showZeros,
    sheetAutoRecoverMinutes: () => getSheetOptions().autoRecoverMinutes,
    sheetDefaultSaveFormat: () => getSheetOptions().defaultSaveFormat,
    slideUserName: () => getSlideOptions().userName,
    slideUserInitials: () => getSlideOptions().userInitials,
    slideDefaultAspect: () => getSlideOptions().defaultAspect,
    slideDefaultSaveFormat: () => getSlideOptions().defaultSaveFormat,
    slideAutoRecoverMinutes: () => getSlideOptions().autoRecoverMinutes,
    slideEndWithBlackSlide: () => getSlideOptions().endWithBlackSlide,
    slideMaxUndoSteps: () => getSlideOptions().maxUndoSteps,
    slideSnapToGuides: () => getSlideOptions().snapToGuides,
    slideSkipTransitionOnBack: () => getSlideOptions().skipTransitionOnBack,
    setSheetShowZeros,
    setSlideSkipTransitionOnBack,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
