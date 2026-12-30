// Clean-room Workbook & Presentation Options (`파일 ▸ 옵션…` for SHEET & SLIDE, PD-493, PD-1147):
// Fail-closed bounds validation, localStorage persistence, left-vertical category tabs,
// reference-aligned Accessibility tabs, and live runtime synchronization.

(function (host) {
  "use strict";

  const SHEET_STORAGE_KEY = "consorsoffice.sheet-options";
  const SLIDE_STORAGE_KEY = "consorsoffice.slide-options";

  const CALC_MODES = new Set(["auto", "autoNoTable", "manual"]);
  const ENTER_DIRS = new Set(["down", "right", "up", "left", "none"]);
  const SHEET_SAVE_FORMATS = new Set(["xlsx", "ods", "csv"]);
  const SLIDE_SAVE_FORMATS = new Set(["pptx", "odp"]);
  const SLIDE_ASPECTS = new Set(["16:9", "4:3"]);
  const SCREENTIP_STYLES = new Set(["full", "name", "none"]);
  const SOUND_SCHEMES = new Set(["modern", "classic"]);
  const SHEET_FONT_SIZE_PRESETS = Object.freeze([8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]);
  const QUICK_TOOLBAR_POSITIONS = new Set(["above", "below"]);
  const QUICK_CMD_DEFS = Object.freeze([
    ["new", "새로 만들기", "file-plus"],
    ["open", "열기", "folder-open"],
    ["save", "저장", "save"],
    ["undo", "실행 취소", "undo"],
    ["redo", "다시 실행", "redo"],
    ["print", "인쇄", "printer"],
    ["cut", "잘라내기", "cut"],
    ["copy", "복사", "copy"],
    ["paste", "붙여넣기", "paste"],
    ["find", "찾기", "search"],
    ["table", "표", "table"],
    ["comment", "새 메모", "new-note"],
  ]);
  const ALL_QUICK_COMMANDS = Object.freeze(QUICK_CMD_DEFS.map(([key]) => key));
  const DEFAULT_QUICK_COMMANDS = Object.freeze(["new", "open", "save", "undo", "redo", "print"]);
  const QUICK_CMD_MAP = Object.freeze(Object.fromEntries(QUICK_CMD_DEFS.map(([key, label, icon]) => [key, { key, label, icon }])));

  function cleanQuickList(value, allowed) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const item of value) {
      if (typeof item === "string" && allowed.includes(item) && !out.includes(item)) out.push(item);
      if (out.length >= allowed.length) break;
    }
    return out;
  }

  function normalizeQuickState(src) {
    const hasCommands = Array.isArray(src.quickCommands);
    const hidden = cleanQuickList(src.hiddenQuickCommands, DEFAULT_QUICK_COMMANDS);
    const quickCommands = hasCommands
      ? cleanQuickList(src.quickCommands, ALL_QUICK_COMMANDS)
      : DEFAULT_QUICK_COMMANDS.filter((key) => !hidden.includes(key));
    return {
      quickCommands,
      hiddenQuickCommands: DEFAULT_QUICK_COMMANDS.filter((key) => !quickCommands.includes(key)),
    };
  }

  const SHEET_DEFAULTS = Object.freeze({
    defaultFontSizePt: 11,
    newSheetCount: 1,
    userName: "",
    calcMode: "auto",
    calcOnSave: true,
    calcIterate: false,
    calcIterateCount: 100,
    calcIterateDelta: 0.001,
    r1c1: false,
    // 수식 (PD-1154)
    formulaAutocomplete: true,
    useTableNames: true,
    useGetPivotData: true,
    suggestLegacyFormulas: true,
    backgroundErrorCheck: true,
    errorIndicatorColor: "#007c00",
    enterMoveDir: "down",
    showGridlines: true,
    showZeros: true,
    autoRecoverMinutes: 10,
    defaultSaveFormat: "xlsx",
    // 접근성 (PD-1147)
    a11yLiveCheck: false,
    a11ySound: false,
    a11ySoundScheme: "modern",
    a11yAnimation: true,
    screenTipStyle: "full",
    showFunctionScreenTips: true,
    showStartScreen: true,
    // 빠른 실행 도구 모음 (PD-1149)
    showQuickToolbar: true,
    quickToolbarPosition: "above",
    quickCommands: DEFAULT_QUICK_COMMANDS,
    hiddenQuickCommands: Object.freeze([]),
    // 리본 사용자 지정 (PD-1148)
    ribbonCustomization: null,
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
    // 접근성 (PD-1147)
    a11yLiveCheck: false,
    a11ySound: false,
    a11ySoundScheme: "modern",
    screenTipStyle: "full",
    a11yScreenTipShortcuts: true,
    showStartScreen: true,
    // 빠른 실행 도구 모음 (PD-1149)
    showQuickToolbar: true,
    quickToolbarPosition: "above",
    quickCommands: DEFAULT_QUICK_COMMANDS,
    hiddenQuickCommands: Object.freeze([]),
    // 리본 사용자 지정 (PD-1148)
    ribbonCustomization: null,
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

  function cleanColor(raw, fallback) {
    if (typeof raw !== "string") return fallback;
    const value = raw.trim();
    return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
  }

  function cleanDelta(raw, fallback) {
    if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 && raw <= 1e100 ? raw : fallback;
    if (typeof raw !== "string") return fallback;
    const value = raw.trim();
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return fallback;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 && n <= 1e100 ? n : fallback;
  }

  function normalizeSheetOptions(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const quick = normalizeQuickState(src);
    return {
      defaultFontSizePt: inRangeInt(src.defaultFontSizePt, 1, 409, SHEET_DEFAULTS.defaultFontSizePt),
      newSheetCount: inRangeInt(src.newSheetCount, 1, 16, SHEET_DEFAULTS.newSheetCount),
      userName: cleanText(src.userName, 64),
      calcMode: CALC_MODES.has(src.calcMode) ? src.calcMode : SHEET_DEFAULTS.calcMode,
      calcOnSave: typeof src.calcOnSave === "boolean" ? src.calcOnSave : SHEET_DEFAULTS.calcOnSave,
      calcIterate: typeof src.calcIterate === "boolean" ? src.calcIterate : SHEET_DEFAULTS.calcIterate,
      calcIterateCount: inRangeInt(src.calcIterateCount, 1, 32767, SHEET_DEFAULTS.calcIterateCount),
      calcIterateDelta: cleanDelta(src.calcIterateDelta, SHEET_DEFAULTS.calcIterateDelta),
      r1c1: typeof src.r1c1 === "boolean" ? src.r1c1 : SHEET_DEFAULTS.r1c1,
      formulaAutocomplete: typeof src.formulaAutocomplete === "boolean" ? src.formulaAutocomplete : SHEET_DEFAULTS.formulaAutocomplete,
      useTableNames: typeof src.useTableNames === "boolean" ? src.useTableNames : SHEET_DEFAULTS.useTableNames,
      useGetPivotData: typeof src.useGetPivotData === "boolean" ? src.useGetPivotData : SHEET_DEFAULTS.useGetPivotData,
      suggestLegacyFormulas: typeof src.suggestLegacyFormulas === "boolean" ? src.suggestLegacyFormulas : SHEET_DEFAULTS.suggestLegacyFormulas,
      backgroundErrorCheck: typeof src.backgroundErrorCheck === "boolean" ? src.backgroundErrorCheck : SHEET_DEFAULTS.backgroundErrorCheck,
      errorIndicatorColor: cleanColor(src.errorIndicatorColor, SHEET_DEFAULTS.errorIndicatorColor),
      enterMoveDir: ENTER_DIRS.has(src.enterMoveDir) ? src.enterMoveDir : SHEET_DEFAULTS.enterMoveDir,
      showGridlines: typeof src.showGridlines === "boolean" ? src.showGridlines : SHEET_DEFAULTS.showGridlines,
      showZeros: typeof src.showZeros === "boolean" ? src.showZeros : SHEET_DEFAULTS.showZeros,
      autoRecoverMinutes: inRangeInt(src.autoRecoverMinutes, 1, 120, SHEET_DEFAULTS.autoRecoverMinutes),
      defaultSaveFormat: SHEET_SAVE_FORMATS.has(src.defaultSaveFormat) ? src.defaultSaveFormat : SHEET_DEFAULTS.defaultSaveFormat,
      a11yLiveCheck: typeof src.a11yLiveCheck === "boolean" ? src.a11yLiveCheck : SHEET_DEFAULTS.a11yLiveCheck,
      a11ySound: typeof src.a11ySound === "boolean" ? src.a11ySound : SHEET_DEFAULTS.a11ySound,
      a11ySoundScheme: SOUND_SCHEMES.has(src.a11ySoundScheme) ? src.a11ySoundScheme : SHEET_DEFAULTS.a11ySoundScheme,
      a11yAnimation: typeof src.a11yAnimation === "boolean" ? src.a11yAnimation : SHEET_DEFAULTS.a11yAnimation,
      screenTipStyle: SCREENTIP_STYLES.has(src.screenTipStyle) ? src.screenTipStyle : SHEET_DEFAULTS.screenTipStyle,
      showFunctionScreenTips: typeof src.showFunctionScreenTips === "boolean" ? src.showFunctionScreenTips : SHEET_DEFAULTS.showFunctionScreenTips,
      showStartScreen: typeof src.showStartScreen === "boolean" ? src.showStartScreen : SHEET_DEFAULTS.showStartScreen,
      showQuickToolbar: typeof src.showQuickToolbar === "boolean" ? src.showQuickToolbar : SHEET_DEFAULTS.showQuickToolbar,
      quickToolbarPosition: QUICK_TOOLBAR_POSITIONS.has(src.quickToolbarPosition) ? src.quickToolbarPosition : SHEET_DEFAULTS.quickToolbarPosition,
      quickCommands: quick.quickCommands,
      hiddenQuickCommands: quick.hiddenQuickCommands,
      ribbonCustomization:
        host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__?.normalizeRibbonCustomization?.("SHEET", src.ribbonCustomization) ?? null,
    };
  }

  function normalizeSlideOptions(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const quick = normalizeQuickState(src);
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
      a11yLiveCheck: typeof src.a11yLiveCheck === "boolean" ? src.a11yLiveCheck : SLIDE_DEFAULTS.a11yLiveCheck,
      a11ySound: typeof src.a11ySound === "boolean" ? src.a11ySound : SLIDE_DEFAULTS.a11ySound,
      a11ySoundScheme: SOUND_SCHEMES.has(src.a11ySoundScheme) ? src.a11ySoundScheme : SLIDE_DEFAULTS.a11ySoundScheme,
      screenTipStyle: SCREENTIP_STYLES.has(src.screenTipStyle) ? src.screenTipStyle : SLIDE_DEFAULTS.screenTipStyle,
      a11yScreenTipShortcuts: typeof src.a11yScreenTipShortcuts === "boolean" ? src.a11yScreenTipShortcuts : SLIDE_DEFAULTS.a11yScreenTipShortcuts,
      showStartScreen: typeof src.showStartScreen === "boolean" ? src.showStartScreen : SLIDE_DEFAULTS.showStartScreen,
      showQuickToolbar: typeof src.showQuickToolbar === "boolean" ? src.showQuickToolbar : SLIDE_DEFAULTS.showQuickToolbar,
      quickToolbarPosition: QUICK_TOOLBAR_POSITIONS.has(src.quickToolbarPosition) ? src.quickToolbarPosition : SLIDE_DEFAULTS.quickToolbarPosition,
      quickCommands: quick.quickCommands,
      hiddenQuickCommands: quick.hiddenQuickCommands,
      ribbonCustomization:
        host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__?.normalizeRibbonCustomization?.("SLIDE", src.ribbonCustomization) ?? null,
    };
  }

  let sheetCached = null;
  let slideCached = null;
  let sheetRibbonCustomizer = null;
  let slideRibbonCustomizer = null;
  let sheetQuickController = null;
  let slideQuickController = null;
  let runtime = {};
  let fallbackAudioCtx = null;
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

  function playTone(kind, scheme) {
    const shared = host.__CONSORSOFFICE_DOC_OPTIONS__?.playFeedbackTone;
    if (typeof shared === "function") return shared(kind, scheme);
    const AudioCtor = host.AudioContext || host.webkitAudioContext;
    if (typeof AudioCtor !== "function") return true;
    try {
      fallbackAudioCtx ??= new AudioCtor();
      if (fallbackAudioCtx.state === "suspended") void fallbackAudioCtx.resume?.();
      const now = fallbackAudioCtx.currentTime || 0;
      const osc = fallbackAudioCtx.createOscillator();
      const gain = fallbackAudioCtx.createGain();
      const isClassic = scheme === "classic";
      osc.type = isClassic ? "triangle" : "sine";
      const baseFreq = kind === "warn" ? 392 : isClassic ? 880 : 523.25;
      osc.frequency.setValueAtTime(baseFreq, now);
      if (!isClassic && kind !== "warn") osc.frequency.setValueAtTime(659.25, now + 0.035);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + (isClassic ? 0.055 : 0.08));
      osc.connect(gain);
      gain.connect(fallbackAudioCtx.destination);
      osc.start(now);
      osc.stop(now + (isClassic ? 0.06 : 0.085));
      return true;
    } catch {
      return false;
    }
  }

  function playSheetFeedbackSound(kind = "complete") {
    const o = getSheetOptions();
    if (!o.a11ySound) return false;
    return playTone(kind, o.a11ySoundScheme);
  }

  function playSlideFeedbackSound(kind = "complete") {
    const o = getSlideOptions();
    if (!o.a11ySound) return false;
    return playTone(kind, o.a11ySoundScheme);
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

  function syncModuleDomOptions(moduleCode, document = host.document) {
    const root = document?.documentElement;
    if (!root) return;
    if (moduleCode === "SHEET") {
      const o = getSheetOptions();
      root.dataset.eoA11yLive = String(o.a11yLiveCheck);
      root.dataset.eoA11ySound = String(o.a11ySound);
      root.dataset.eoA11ySoundScheme = o.a11ySoundScheme;
      root.dataset.eoReduceMotion = String(!o.a11yAnimation);
      root.dataset.eoScreentipStyle = o.screenTipStyle;
      root.dataset.eoFnScreenTips = String(o.showFunctionScreenTips);
      root.dataset.eoShowStartScreen = String(o.showStartScreen);
    } else if (moduleCode === "SLIDE") {
      const o = getSlideOptions();
      root.dataset.eoA11yLive = String(o.a11yLiveCheck);
      root.dataset.eoA11ySound = String(o.a11ySound);
      root.dataset.eoA11ySoundScheme = o.a11ySoundScheme;
      root.dataset.eoReduceMotion = "false";
      root.dataset.eoScreentipStyle = o.screenTipStyle;
      root.dataset.eoScreentipShortcuts = String(o.a11yScreenTipShortcuts);
      root.dataset.eoShowStartScreen = String(o.showStartScreen);
    }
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
      const calc = host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__;
      if (calc?.set) {
        const current = { ...(calc.DEFAULT_OPTIONS || {}), ...(calc.get?.() || {}) };
        calc.set(
          {
            ...current,
            mode: opts.calcMode,
            calcOnSave: opts.calcOnSave,
            iterate: opts.calcIterate,
            iterateCount: opts.calcIterateCount,
            iterateDelta: opts.calcIterateDelta,
          },
          document,
        );
      } else {
        calc?.setMode?.(opts.calcMode, document);
      }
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
    syncModuleDomOptions("SHEET", document);
  }

  function applySlideLive(opts, document = host.document) {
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
    syncModuleDomOptions("SLIDE", document);
  }

  function syncSoundSchemeControl(document, cbId, selId) {
    const cb = document.getElementById(cbId);
    const sel = document.getElementById(selId);
    if (!sel) return;
    sel.disabled = !cb?.checked;
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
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
        let nextIdx = -1;
        if (ev.key === "ArrowRight" || ev.key === "ArrowDown") nextIdx = (idx + 1) % tabs.length;
        else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (ev.key === "Home") nextIdx = 0;
        else if (ev.key === "End") nextIdx = tabs.length - 1;
        else return;
        ev.preventDefault();
        const next = tabs[nextIdx];
        if (!next) return;
        activate(next.getAttribute(tabAttr));
        next.focus?.();
      });
    });
    return activate;
  }

  function bindDialog(document, dialogId, tabAttr, panelAttr, okBtnId, onApply, onBindExtra) {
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

    onBindExtra?.(dialog, kit);

    document.getElementById(okBtnId)?.addEventListener("click", () => {
      onApply();
      if (kit) kit.closeDialog(dialogId);
      else dialog.close?.();
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = "옵션을 저장했습니다";
    });
    return activateTab;
  }

  function setSheetA11yFontSelect(document, kit, sizePt) {
    const sel = document.getElementById("sheet-opt-a11y-font-size");
    if (!sel) return;
    const str = String(sizePt);
    const hasOpt = Array.from(sel.querySelectorAll?.("option") || []).some((o) => o.value === str);
    if (hasOpt) {
      kit.setSelect("sheet-opt-a11y-font-size", str);
    } else {
      const closest = SHEET_FONT_SIZE_PRESETS.reduce((best, n) => (Math.abs(n - sizePt) < Math.abs(best - sizePt) ? n : best), 11);
      kit.setSelect("sheet-opt-a11y-font-size", String(closest));
    }
  }

  const SHEET_ERROR_RULE_FIELDS = Object.freeze([
    ["sheet-opt-rule-eval-error", "evalError"],
    ["sheet-opt-rule-inconsistent-table", "inconsistentTable"],
    ["sheet-opt-rule-two-digit-years", "twoDigitYears"],
    ["sheet-opt-rule-number-text", "numberAsText"],
    ["sheet-opt-rule-inconsistent", "inconsistent"],
    ["sheet-opt-rule-unsupported-types", "unsupportedDataTypes"],
    ["sheet-opt-rule-omitted", "omittedAdjacent"],
    ["sheet-opt-rule-unlocked-formula", "unlockedFormula"],
    ["sheet-opt-rule-blank-refs", "blankReferences"],
    ["sheet-opt-rule-dv-error", "dataValidationError"],
    ["sheet-opt-rule-misleading-formats", "misleadingNumberFormats"],
  ]);
  const SHEET_ERROR_RULE_DEFAULTS = Object.freeze({
    evalError: true,
    inconsistentTable: true,
    twoDigitYears: true,
    numberAsText: true,
    inconsistent: true,
    unsupportedDataTypes: true,
    omittedAdjacent: true,
    unlockedFormula: true,
    blankReferences: false,
    dataValidationError: true,
    misleadingNumberFormats: true,
  });

  function sheetErrorRulesNow() {
    const loaded = host.__CONSORSOFFICE_SHEET_ERROR_CHECK__?.loadRules?.();
    return loaded && typeof loaded === "object" ? { ...SHEET_ERROR_RULE_DEFAULTS, ...loaded } : { ...SHEET_ERROR_RULE_DEFAULTS };
  }

  function syncSheetErrorRules(kit, rules) {
    for (const [id, key] of SHEET_ERROR_RULE_FIELDS) kit.setChecked(id, Boolean(rules[key]));
  }

  function syncSheetCalcModeControls(document, mode) {
    const sel = document.getElementById("sheet-opt-calc-mode");
    if (sel) sel.value = mode;
    for (const [id, value] of [
      ["sheet-opt-calc-auto", "auto"],
      ["sheet-opt-calc-auto-no-table", "autoNoTable"],
      ["sheet-opt-calc-manual", "manual"],
    ]) {
      const radio = document.getElementById(id);
      if (radio) radio.checked = value === mode;
    }
    const save = document.getElementById("sheet-opt-calc-save");
    if (save) save.disabled = mode !== "manual";
  }

  function syncSheetForm(document, kit) {
    const o = getSheetOptions();
    const activeSheet = runtime.getActiveSheetName?.() || "Sheet1";
    const calcApi = host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__;
    const liveCalc = calcApi?.mode?.() || o.calcMode;
    const calcState = { ...(calcApi?.DEFAULT_OPTIONS || {}), ...(calcApi?.get?.() || {}) };
    const calcMode = CALC_MODES.has(liveCalc) ? liveCalc : o.calcMode;
    const liveGrid = host.__CONSORSOFFICE_SHEET_VIEW_STATE__?.gridShown?.(activeSheet);
    const liveFont = host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.get?.()?.size;
    const fontSizePt = liveFont || o.defaultFontSizePt;
    kit.setVal("sheet-opt-font-size", String(fontSizePt));
    kit.setVal("sheet-opt-sheet-count", String(o.newSheetCount));
    kit.setVal("sheet-opt-user-name", o.userName);
    syncSheetCalcModeControls(document, calcMode);
    kit.setChecked("sheet-opt-calc-save", calcState.calcOnSave !== false);
    kit.setChecked("sheet-opt-calc-iterate", calcState.iterate === true);
    kit.setVal("sheet-opt-calc-iterate-count", String(calcState.iterateCount ?? 100));
    kit.setVal("sheet-opt-calc-iterate-delta", String(calcState.iterateDelta ?? 0.001));
    kit.setChecked("sheet-opt-r1c1", o.r1c1);
    kit.setChecked("sheet-opt-formula-autocomplete", o.formulaAutocomplete);
    kit.setChecked("sheet-opt-use-table-names", o.useTableNames);
    kit.setChecked("sheet-opt-use-getpivotdata", o.useGetPivotData);
    kit.setChecked("sheet-opt-suggest-legacy", o.suggestLegacyFormulas);
    kit.setChecked("sheet-opt-errcheck-background", o.backgroundErrorCheck);
    kit.setVal("sheet-opt-error-indicator-color", o.errorIndicatorColor);
    document
      .getElementById("sheet-opt-error-indicator-color-host")
      ?.querySelector?.(".dialog-swatch-chip")
      ?.style?.setProperty?.("--dialog-swatch", o.errorIndicatorColor);
    syncSheetErrorRules(kit, sheetErrorRulesNow());
    kit.setSelect("sheet-opt-enter-dir", o.enterMoveDir);
    kit.setChecked("sheet-opt-gridlines", liveGrid !== undefined ? Boolean(liveGrid) : o.showGridlines);
    kit.setChecked("sheet-opt-show-zeros", o.showZeros);
    kit.setVal("sheet-opt-autorecover-min", String(o.autoRecoverMinutes));
    kit.setSelect("sheet-opt-save-fmt", o.defaultSaveFormat);
    kit.setChecked("sheet-opt-a11y-live", o.a11yLiveCheck);
    kit.setChecked("sheet-opt-a11y-sound", o.a11ySound);
    kit.setSelect("sheet-opt-a11y-sound-scheme", o.a11ySoundScheme);
    syncSoundSchemeControl(document, "sheet-opt-a11y-sound", "sheet-opt-a11y-sound-scheme");
    kit.setChecked("sheet-opt-a11y-animation", o.a11yAnimation);
    kit.setSelect("sheet-opt-a11y-screentip-style", o.screenTipStyle);
    kit.setChecked("sheet-opt-a11y-fn-screentips", o.showFunctionScreenTips);
    kit.setChecked("sheet-opt-a11y-start-screen", o.showStartScreen);
    setSheetA11yFontSelect(document, kit, fontSizePt);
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
    kit.setChecked("slide-opt-a11y-live", o.a11yLiveCheck);
    kit.setChecked("slide-opt-a11y-sound", o.a11ySound);
    kit.setSelect("slide-opt-a11y-sound-scheme", o.a11ySoundScheme);
    syncSoundSchemeControl(document, "slide-opt-a11y-sound", "slide-opt-a11y-sound-scheme");
    kit.setSelect("slide-opt-a11y-screentip-style", o.screenTipStyle);
    kit.setChecked("slide-opt-a11y-shortcuts", o.a11yScreenTipShortcuts);
    kit.setChecked("slide-opt-a11y-start-screen", o.showStartScreen);
  }

  function createQuickController(doc, ids) {
    let draft = [...DEFAULT_QUICK_COMMANDS];
    let selectedAvail = ALL_QUICK_COMMANDS[0];
    let selectedActive = DEFAULT_QUICK_COMMANDS[0];
    const byId = (id) => doc.getElementById(id);
    const availableBox = byId(ids.available);
    const activeBox = byId(ids.commands);
    const showBox = byId(ids.show);
    const aboveRadio = byId(ids.posAbove);
    const belowRadio = byId(ids.posBelow);
    const addBtn = byId(ids.add);
    const removeBtn = byId(ids.remove);
    const upBtn = byId(ids.up);
    const downBtn = byId(ids.down);

    const makeItem = (key, selected, onClick) => {
      const meta = QUICK_CMD_MAP[key];
      const item = doc.createElement("button");
      item.type = "button";
      item.className = "doc-opt-qat-item" + (selected ? " active" : "");
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", selected ? "true" : "false");
      item.dataset.quickCmdKey = key;
      const glyph = doc.createElement("span");
      glyph.className = "doc-opt-cmd-glyph";
      glyph.dataset.icon = meta?.icon || "file-plus";
      glyph.setAttribute("aria-hidden", "true");
      const text = doc.createElement("span");
      text.textContent = meta?.label || key;
      item.appendChild(glyph);
      item.appendChild(text);
      item.addEventListener("click", onClick);
      return item;
    };

    const getState = () => {
      const quickCommands = cleanQuickList(draft, ALL_QUICK_COMMANDS);
      return {
        quickCommands,
        hiddenQuickCommands: DEFAULT_QUICK_COMMANDS.filter((key) => !quickCommands.includes(key)),
        showQuickToolbar: showBox ? Boolean(showBox.checked) : true,
        quickToolbarPosition: belowRadio?.checked ? "below" : "above",
      };
    };

    const render = () => {
      if (!availableBox || !activeBox) return;
      if (!ALL_QUICK_COMMANDS.includes(selectedAvail)) selectedAvail = ALL_QUICK_COMMANDS[0];
      if (draft.length > 0 && !draft.includes(selectedActive)) selectedActive = draft[0];
      if (draft.length === 0) selectedActive = "";
      availableBox.replaceChildren(
        ...ALL_QUICK_COMMANDS.map((key) =>
          makeItem(key, key === selectedAvail, () => {
            selectedAvail = key;
            render();
          }),
        ),
      );
      activeBox.replaceChildren(
        ...draft.map((key) =>
          makeItem(key, key === selectedActive, () => {
            selectedActive = key;
            render();
          }),
        ),
      );
      const activeIdx = draft.indexOf(selectedActive);
      if (addBtn) addBtn.disabled = !selectedAvail || draft.includes(selectedAvail);
      if (removeBtn) removeBtn.disabled = activeIdx < 0;
      if (upBtn) upBtn.disabled = activeIdx <= 0;
      if (downBtn) downBtn.disabled = activeIdx < 0 || activeIdx >= draft.length - 1;
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, availableBox);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, activeBox);
    };

    addBtn?.addEventListener("click", () => {
      if (!selectedAvail || draft.includes(selectedAvail)) return;
      draft = [...draft, selectedAvail];
      selectedActive = selectedAvail;
      render();
    });
    removeBtn?.addEventListener("click", () => {
      const idx = draft.indexOf(selectedActive);
      if (idx < 0) return;
      draft = draft.filter((key) => key !== selectedActive);
      selectedActive = draft[Math.min(idx, draft.length - 1)] || "";
      render();
    });
    upBtn?.addEventListener("click", () => {
      const idx = draft.indexOf(selectedActive);
      if (idx <= 0) return;
      const copy = [...draft];
      [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
      draft = copy;
      render();
    });
    downBtn?.addEventListener("click", () => {
      const idx = draft.indexOf(selectedActive);
      if (idx < 0 || idx >= draft.length - 1) return;
      const copy = [...draft];
      [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
      draft = copy;
      render();
    });
    byId(ids.reset)?.addEventListener("click", () => {
      draft = [...DEFAULT_QUICK_COMMANDS];
      selectedAvail = ALL_QUICK_COMMANDS[0];
      selectedActive = DEFAULT_QUICK_COMMANDS[0];
      if (showBox) showBox.checked = true;
      if (aboveRadio) aboveRadio.checked = true;
      if (belowRadio) belowRadio.checked = false;
      render();
    });

    const load = (opts) => {
      draft = cleanQuickList(opts?.quickCommands, ALL_QUICK_COMMANDS);
      selectedActive = draft[0] || "";
      selectedAvail = ALL_QUICK_COMMANDS.find((key) => !draft.includes(key)) || ALL_QUICK_COMMANDS[0];
      if (showBox) showBox.checked = opts?.showQuickToolbar !== false;
      const below = opts?.quickToolbarPosition === "below";
      if (aboveRadio) aboveRadio.checked = !below;
      if (belowRadio) belowRadio.checked = below;
      render();
    };

    return { load, getState };
  }

  function openSheetOptions(env) {
    const doc = env?.document || host.document;
    if (!doc) return false;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc);
    if (!kit) return false;
    const activateTab = bindDialog(
      doc,
      "sheet-options-dialog",
      "data-sheet-opt-tab",
      "data-sheet-opt-panel",
      "btn-sheet-opt-ok",
      () => {
        const prev = getSheetOptions();
        const genFontVal = kit.val("sheet-opt-font-size");
        const a11yFontVal = kit.val("sheet-opt-a11y-font-size");
        const rawFont =
          genFontVal === String(prev.defaultFontSizePt) && a11yFontVal && a11yFontVal !== String(prev.defaultFontSizePt)
            ? a11yFontVal
            : genFontVal;
        const next = normalizeSheetOptions({
          defaultFontSizePt: rawFont,
          newSheetCount: kit.val("sheet-opt-sheet-count"),
          userName: kit.val("sheet-opt-user-name"),
          calcMode: kit.val("sheet-opt-calc-mode"),
          calcOnSave: kit.checked("sheet-opt-calc-save"),
          calcIterate: kit.checked("sheet-opt-calc-iterate"),
          calcIterateCount: kit.val("sheet-opt-calc-iterate-count"),
          calcIterateDelta: kit.val("sheet-opt-calc-iterate-delta"),
          r1c1: kit.checked("sheet-opt-r1c1"),
          formulaAutocomplete: kit.checked("sheet-opt-formula-autocomplete"),
          useTableNames: kit.checked("sheet-opt-use-table-names"),
          useGetPivotData: kit.checked("sheet-opt-use-getpivotdata"),
          suggestLegacyFormulas: kit.checked("sheet-opt-suggest-legacy"),
          backgroundErrorCheck: kit.checked("sheet-opt-errcheck-background"),
          errorIndicatorColor: kit.val("sheet-opt-error-indicator-color"),
          enterMoveDir: kit.val("sheet-opt-enter-dir"),
          showGridlines: kit.checked("sheet-opt-gridlines"),
          showZeros: kit.checked("sheet-opt-show-zeros"),
          autoRecoverMinutes: kit.val("sheet-opt-autorecover-min"),
          defaultSaveFormat: kit.val("sheet-opt-save-fmt"),
          a11yLiveCheck: kit.checked("sheet-opt-a11y-live"),
          a11ySound: kit.checked("sheet-opt-a11y-sound"),
          a11ySoundScheme: kit.val("sheet-opt-a11y-sound-scheme"),
          a11yAnimation: kit.checked("sheet-opt-a11y-animation"),
          screenTipStyle: kit.val("sheet-opt-a11y-screentip-style"),
          showFunctionScreenTips: kit.checked("sheet-opt-a11y-fn-screentips"),
          showStartScreen: kit.checked("sheet-opt-a11y-start-screen"),
          ...(sheetQuickController?.getState?.() || {}),
          ribbonCustomization: sheetRibbonCustomizer ? sheetRibbonCustomizer.getCustomization() : prev.ribbonCustomization,
        });
        sheetCached = next;
        persistJson(SHEET_STORAGE_KEY, next);
        const rules = {};
        for (const [id, key] of SHEET_ERROR_RULE_FIELDS) rules[key] = kit.checked(id);
        host.__CONSORSOFFICE_SHEET_ERROR_CHECK__?.saveRules?.(rules);
        applySheetLive(next, doc);
        emitChange(doc);
        if (next.a11ySound) playSheetFeedbackSound("confirm");
      },
      (dialog, dlgKit) => {
        sheetRibbonCustomizer = host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__?.mount?.({
          document: doc,
          moduleCode: "SHEET",
          prefix: "sheet-opt-ribbon",
          ids: {
            source: "sheet-opt-ribbon-source",
            scope: "sheet-opt-ribbon-scope",
            "import-file": "sheet-opt-ribbon-import-file",
          },
          kit: dlgKit,
        }) || null;
        sheetQuickController = createQuickController(doc, {
          available: "sheet-opt-quick-available",
          commands: "sheet-opt-quick-commands",
          show: "sheet-opt-quick-show",
          posAbove: "sheet-opt-quick-pos-above",
          posBelow: "sheet-opt-quick-pos-below",
          add: "btn-sheet-opt-quick-add",
          remove: "btn-sheet-opt-quick-remove",
          up: "btn-sheet-opt-quick-up",
          down: "btn-sheet-opt-quick-down",
          reset: "btn-sheet-opt-quick-reset",
        });
        dialog.addEventListener?.("close", () => sheetRibbonCustomizer?.closeMenus?.());
        doc.getElementById("sheet-opt-a11y-sound")?.addEventListener("change", () =>
          syncSoundSchemeControl(doc, "sheet-opt-a11y-sound", "sheet-opt-a11y-sound-scheme")
        );
        for (const radio of dialog.querySelectorAll('input[name="sheet-opt-calc-mode-radio"]')) {
          radio.addEventListener("change", () => {
            const mode = radio.value || radio.getAttribute?.("value") || "auto";
            const sel = doc.getElementById("sheet-opt-calc-mode");
            if (sel) sel.value = mode;
            const save = doc.getElementById("sheet-opt-calc-save");
            if (save) save.disabled = mode !== "manual";
          });
        }
        const colorHost = doc.getElementById("sheet-opt-error-indicator-color-host");
        const colorInput = doc.getElementById("sheet-opt-error-indicator-color");
        if (host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker && colorHost && colorInput) {
          host.__CONSORSOFFICE_COLOR_PICKER__.setupColorPicker(
            colorHost,
            (color) => {
              if (color) colorInput.value = color;
            },
            { remember: true, recentKey: "consorsoffice.sheet.errorIndicatorColors" },
          );
        }
        doc.getElementById("btn-sheet-opt-reset-ignored")?.addEventListener("click", () => {
          const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
          const store = runtime.getSheetDataStore?.() || {};
          const sheets = new Set([...Object.keys(store), runtime.getActiveSheetName?.() || "Sheet1"]);
          for (const sheet of sheets) layout?.setIgnoredErrors?.(sheet, []);
          runtime.getSheetController?.()?.refreshDisplayOptions?.();
          const fb = doc.getElementById("status-command-feedback");
          if (fb) fb.textContent = "무시한 오류를 원래대로 되돌렸습니다";
        });
        let syncingFont = false;
        doc.getElementById("sheet-opt-a11y-font-size")?.addEventListener("change", () => {
          if (syncingFont) return;
          const sel = doc.getElementById("sheet-opt-a11y-font-size");
          const inp = doc.getElementById("sheet-opt-font-size");
          if (!sel || !inp || inp.value === sel.value) return;
          syncingFont = true;
          try {
            dlgKit?.setVal?.("sheet-opt-font-size", sel.value);
          } finally {
            syncingFont = false;
          }
        });
        doc.getElementById("sheet-opt-font-size")?.addEventListener("change", () => {
          if (syncingFont) return;
          const inp = doc.getElementById("sheet-opt-font-size");
          const sel = doc.getElementById("sheet-opt-a11y-font-size");
          if (!inp || !sel) return;
          const parsed = inRangeInt(inp.value, 1, 409, -1);
          if (parsed < 0) return;
          const str = String(parsed);
          if (sel.value === str) return;
          if (!Array.from(sel.querySelectorAll?.("option") || []).some((o) => o.value === str)) return;
          syncingFont = true;
          try {
            dlgKit?.setSelect?.("sheet-opt-a11y-font-size", str);
          } finally {
            syncingFont = false;
          }
        });
      },
    );
    if (!activateTab) return false;
    syncSheetForm(doc, kit);
    const savedSheetOpts = getSheetOptions();
    sheetRibbonCustomizer?.load?.(savedSheetOpts.ribbonCustomization);
    sheetQuickController?.load?.(savedSheetOpts);
    const initialTab = env?.tab || "general";
    activateTab(initialTab);
    kit.openDialog("sheet-options-dialog");
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, doc.getElementById("sheet-options-dialog"));
    if (initialTab === "ribbon") doc.getElementById("sheet-opt-ribbon-source")?.focus?.();
    else if (initialTab === "quick") doc.getElementById("sheet-opt-quick-show")?.focus?.();
    else doc.getElementById("sheet-opt-font-size")?.focus?.();
    return true;
  }

  function openSlideOptions(env) {
    const doc = env?.document || host.document;
    if (!doc) return false;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc);
    if (!kit) return false;
    const activateTab = bindDialog(
      doc,
      "slide-options-dialog",
      "data-slide-opt-tab",
      "data-slide-opt-panel",
      "btn-slide-opt-ok",
      () => {
        const prev = getSlideOptions();
        const next = normalizeSlideOptions({
          userName: kit.val("slide-opt-user-name"),
          userInitials: kit.val("slide-opt-user-initials"),
          defaultAspect: kit.val("slide-opt-aspect"),
          defaultSaveFormat: kit.val("slide-opt-save-fmt"),
          autoRecoverMinutes: kit.val("slide-opt-autorecover-min"),
          endWithBlackSlide: kit.checked("slide-opt-end-black"),
          maxUndoSteps: kit.val("slide-opt-max-undo"),
          snapToGuides: kit.checked("slide-opt-snap"),
          a11yLiveCheck: kit.checked("slide-opt-a11y-live"),
          a11ySound: kit.checked("slide-opt-a11y-sound"),
          a11ySoundScheme: kit.val("slide-opt-a11y-sound-scheme"),
          screenTipStyle: kit.val("slide-opt-a11y-screentip-style"),
          a11yScreenTipShortcuts: kit.checked("slide-opt-a11y-shortcuts"),
          showStartScreen: kit.checked("slide-opt-a11y-start-screen"),
          ...(slideQuickController?.getState?.() || {}),
          ribbonCustomization: slideRibbonCustomizer ? slideRibbonCustomizer.getCustomization() : prev.ribbonCustomization,
        });
        slideCached = next;
        persistJson(SLIDE_STORAGE_KEY, next);
        applySlideLive(next, doc);
        emitChange(doc);
        if (next.a11ySound) playSlideFeedbackSound("confirm");
      },
      (dialog, dlgKit) => {
        slideRibbonCustomizer = host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__?.mount?.({
          document: doc,
          moduleCode: "SLIDE",
          prefix: "slide-opt-ribbon",
          ids: {
            source: "slide-opt-ribbon-source",
            scope: "slide-opt-ribbon-scope",
            "import-file": "slide-opt-ribbon-import-file",
          },
          kit: dlgKit,
        }) || null;
        slideQuickController = createQuickController(doc, {
          available: "slide-opt-quick-available",
          commands: "slide-opt-quick-commands",
          show: "slide-opt-quick-show",
          posAbove: "slide-opt-quick-pos-above",
          posBelow: "slide-opt-quick-pos-below",
          add: "btn-slide-opt-quick-add",
          remove: "btn-slide-opt-quick-remove",
          up: "btn-slide-opt-quick-up",
          down: "btn-slide-opt-quick-down",
          reset: "btn-slide-opt-quick-reset",
        });
        dialog.addEventListener?.("close", () => slideRibbonCustomizer?.closeMenus?.());
        doc.getElementById("slide-opt-a11y-sound")?.addEventListener("change", () =>
          syncSoundSchemeControl(doc, "slide-opt-a11y-sound", "slide-opt-a11y-sound-scheme")
        );
      },
    );
    if (!activateTab) return false;
    syncSlideForm(doc, kit);
    const savedSlideOpts = getSlideOptions();
    slideRibbonCustomizer?.load?.(savedSlideOpts.ribbonCustomization);
    slideQuickController?.load?.(savedSlideOpts);
    const initialTab = env?.tab || "general";
    activateTab(initialTab);
    kit.openDialog("slide-options-dialog");
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, doc.getElementById("slide-options-dialog"));
    if (initialTab === "ribbon") doc.getElementById("slide-opt-ribbon-source")?.focus?.();
    else if (initialTab === "quick") doc.getElementById("slide-opt-quick-show")?.focus?.();
    else doc.getElementById("slide-opt-user-name")?.focus?.();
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
      sheetOpts.calcOnSave !== SHEET_DEFAULTS.calcOnSave ||
      sheetOpts.calcIterate !== SHEET_DEFAULTS.calcIterate ||
      sheetOpts.calcIterateCount !== SHEET_DEFAULTS.calcIterateCount ||
      sheetOpts.calcIterateDelta !== SHEET_DEFAULTS.calcIterateDelta ||
      sheetOpts.showGridlines !== SHEET_DEFAULTS.showGridlines ||
      sheetOpts.r1c1 !== SHEET_DEFAULTS.r1c1 ||
      sheetOpts.showZeros !== SHEET_DEFAULTS.showZeros ||
      sheetOpts.formulaAutocomplete !== SHEET_DEFAULTS.formulaAutocomplete ||
      sheetOpts.useTableNames !== SHEET_DEFAULTS.useTableNames ||
      sheetOpts.useGetPivotData !== SHEET_DEFAULTS.useGetPivotData ||
      sheetOpts.suggestLegacyFormulas !== SHEET_DEFAULTS.suggestLegacyFormulas ||
      sheetOpts.backgroundErrorCheck !== SHEET_DEFAULTS.backgroundErrorCheck ||
      sheetOpts.errorIndicatorColor !== SHEET_DEFAULTS.errorIndicatorColor;
    if (hasCustomSheet) {
      applySheetLive(sheetOpts, doc, {
        syncCalc:
          sheetOpts.calcMode !== SHEET_DEFAULTS.calcMode ||
          sheetOpts.calcOnSave !== SHEET_DEFAULTS.calcOnSave ||
          sheetOpts.calcIterate !== SHEET_DEFAULTS.calcIterate ||
          sheetOpts.calcIterateCount !== SHEET_DEFAULTS.calcIterateCount ||
          sheetOpts.calcIterateDelta !== SHEET_DEFAULTS.calcIterateDelta,
        syncGrid: sheetOpts.showGridlines !== SHEET_DEFAULTS.showGridlines,
        syncFont: sheetOpts.defaultFontSizePt !== SHEET_DEFAULTS.defaultFontSizePt,
      });
    }
    const slideOpts = getSlideOptions();
    if (slideOpts.defaultAspect !== SLIDE_DEFAULTS.defaultAspect || !slideOpts.snapToGuides) {
      applySlideLive(slideOpts, doc);
    }
    const activeMod = doc.getElementById?.("app")?.dataset?.module;
    if (activeMod === "SHEET" || activeMod === "SLIDE") syncModuleDomOptions(activeMod, doc);
  }

  host.__CONSORSOFFICE_OFFICE_OPTIONS__ = Object.freeze({
    SHEET_STORAGE_KEY,
    SLIDE_STORAGE_KEY,
    registerRuntime,
    initBootDefaults,
    syncModuleDomOptions,
    openSheetOptions,
    openSlideOptions,
    openForModule,
    getSheetOptions,
    getSlideOptions,
    sheetDefaultFontSizePt: () => getSheetOptions().defaultFontSizePt,
    sheetNewSheetCount: () => getSheetOptions().newSheetCount,
    sheetUserName: () => getSheetOptions().userName,
    sheetCalcMode: () => getSheetOptions().calcMode,
    sheetCalcOnSave: () => getSheetOptions().calcOnSave,
    sheetCalcIterate: () => getSheetOptions().calcIterate,
    sheetCalcIterateCount: () => getSheetOptions().calcIterateCount,
    sheetCalcIterateDelta: () => getSheetOptions().calcIterateDelta,
    sheetR1C1: () => getSheetOptions().r1c1,
    sheetFormulaAutocomplete: () => getSheetOptions().formulaAutocomplete,
    sheetUseTableNames: () => getSheetOptions().useTableNames,
    sheetUseGetPivotData: () => getSheetOptions().useGetPivotData,
    sheetSuggestLegacyFormulas: () => getSheetOptions().suggestLegacyFormulas,
    sheetBackgroundErrorCheck: () => getSheetOptions().backgroundErrorCheck,
    sheetErrorIndicatorColor: () => getSheetOptions().errorIndicatorColor,
    sheetEnterDirection: () => getSheetOptions().enterMoveDir,
    sheetShowGridlines: () => getSheetOptions().showGridlines,
    sheetShowZeros: () => getSheetOptions().showZeros,
    sheetAutoRecoverMinutes: () => getSheetOptions().autoRecoverMinutes,
    sheetDefaultSaveFormat: () => getSheetOptions().defaultSaveFormat,
    sheetA11yLiveCheck: () => getSheetOptions().a11yLiveCheck,
    sheetA11ySound: () => getSheetOptions().a11ySound,
    sheetA11ySoundScheme: () => getSheetOptions().a11ySoundScheme,
    sheetA11yAnimation: () => getSheetOptions().a11yAnimation,
    sheetScreenTipStyle: () => getSheetOptions().screenTipStyle,
    sheetShowFunctionScreenTips: () => getSheetOptions().showFunctionScreenTips,
    sheetShowStartScreen: () => getSheetOptions().showStartScreen,
    sheetShowQuickToolbar: () => getSheetOptions().showQuickToolbar,
    sheetQuickToolbarPosition: () => getSheetOptions().quickToolbarPosition,
    sheetQuickCommands: () => [...getSheetOptions().quickCommands],
    sheetHiddenQuickCommands: () => [...getSheetOptions().hiddenQuickCommands],
    sheetRibbonCustomization: () => getSheetOptions().ribbonCustomization,
    getSheetRibbonCustomizer: () => sheetRibbonCustomizer,
    playSheetFeedbackSound,
    slideUserName: () => getSlideOptions().userName,
    slideUserInitials: () => getSlideOptions().userInitials,
    slideDefaultAspect: () => getSlideOptions().defaultAspect,
    slideDefaultSaveFormat: () => getSlideOptions().defaultSaveFormat,
    slideAutoRecoverMinutes: () => getSlideOptions().autoRecoverMinutes,
    slideEndWithBlackSlide: () => getSlideOptions().endWithBlackSlide,
    slideMaxUndoSteps: () => getSlideOptions().maxUndoSteps,
    slideSnapToGuides: () => getSlideOptions().snapToGuides,
    slideSkipTransitionOnBack: () => getSlideOptions().skipTransitionOnBack,
    slideA11yLiveCheck: () => getSlideOptions().a11yLiveCheck,
    slideA11ySound: () => getSlideOptions().a11ySound,
    slideA11ySoundScheme: () => getSlideOptions().a11ySoundScheme,
    slideScreenTipStyle: () => getSlideOptions().screenTipStyle,
    slideA11yScreenTipShortcuts: () => getSlideOptions().a11yScreenTipShortcuts,
    slideShowStartScreen: () => getSlideOptions().showStartScreen,
    slideShowQuickToolbar: () => getSlideOptions().showQuickToolbar,
    slideQuickToolbarPosition: () => getSlideOptions().quickToolbarPosition,
    slideQuickCommands: () => [...getSlideOptions().quickCommands],
    slideHiddenQuickCommands: () => [...getSlideOptions().hiddenQuickCommands],
    slideRibbonCustomization: () => getSlideOptions().ribbonCustomization,
    getSlideRibbonCustomizer: () => slideRibbonCustomizer,
    playSlideFeedbackSound,
    setSheetShowZeros,
    setSlideSkipTransitionOnBack,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
