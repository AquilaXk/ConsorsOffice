// Clean-room Workbook & Presentation Options (`파일 ▸ 옵션…` for SHEET & SLIDE, PD-493, PD-1147, PD-1155, PD-1166):
// Fail-closed bounds validation, localStorage persistence, left-vertical category tabs,
// reference-aligned Accessibility and SHEET/SLIDE Proofing tabs, and live runtime synchronization.

(function (host) {
  "use strict";

  const SHEET_STORAGE_KEY = "consorsoffice.sheet-options";
  const SLIDE_STORAGE_KEY = "consorsoffice.slide-options";

  const CALC_MODES = new Set(["auto", "autoNoTable", "manual"]);
  const ENTER_DIRS = new Set(["down", "right", "up", "left", "none"]);
  const CURSOR_MOVES = new Set(["logical", "visible"]);
  const SHEET_RULER_UNITS = new Set(["in", "cm", "mm", "pt"]);
  const COMMENTS_MODES = new Set(["none", "indicator", "all"]);
  const GRIDLINE_COLORS = new Set(["auto", "black", "blue", "green", "red", "gray"]);
  const OBJECTS_MODES = new Set(["all", "hide"]);
  const SLIDE_PASTE_OPTIONS = new Set(["targetTheme", "sourceTheme", "textOnly"]);
  const SLIDE_OPEN_WITH = new Set(["desktop", "browser"]);
  const SLIDE_IMAGE_QUALITIES = new Set(["presentation", "print", "email", "document"]);
  const SLIDE_IMAGE_RESOLUTIONS = new Set(["high"]);
  const SLIDE_OPEN_VIEWS = new Set(["saved", "normal", "slideSorter", "notes"]);
  const ADV_CURRENT_SCOPE = new Set(["current"]);
  const SHEET_SAVE_FORMATS = new Set(["xlsx", "ods", "csv"]);
  const SLIDE_SAVE_FORMATS = new Set(["pptx", "odp"]);
  const SLIDE_ASPECTS = new Set(["16:9", "4:3"]);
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
  const DEFAULT_REPLACEMENTS = Object.freeze([
    Object.freeze({ from: "(c)", to: "\u00A9" }),
    Object.freeze({ from: "(e)", to: "\u20AC" }),
    Object.freeze({ from: "(ks)", to: "\u327F" }),
    Object.freeze({ from: "(r)", to: "\u00AE" }),
    Object.freeze({ from: "(tel)", to: "\u260E" }),
  ]);
  const PROOF_LANGUAGES = new Set(["ko-KR"]);
  // PD-1178: 피벗 기본 레이아웃 편집 대화상자(부분합·총합계·보고서 레이아웃·레이블 반복·빈 행).
  const PIVOT_LAYOUT_SUBTOTALS = new Set(["top", "bottom", "none"]);
  const PIVOT_LAYOUT_GRAND_TOTALS = new Set(["rowsAndColumns", "rows", "columns", "off"]);
  const PIVOT_LAYOUT_REPORTS = new Set(["compact", "outline", "tabular"]);
  const PIVOT_LAYOUT_DEFAULTS = Object.freeze({
    pivotDefaultSubtotals: "top",
    pivotDefaultIncludeFiltered: false,
    pivotDefaultGrandTotals: "rowsAndColumns",
    pivotDefaultReportLayout: "compact",
    pivotDefaultRepeatLabels: false,
    pivotDefaultBlankRows: false,
  });
  // PD-1180/PD-1181: 사용자 지정 목록 상한. 목록은 통합 문서에 저장하고, 전역
  // `consorsoffice.sheet-options`에도 같은 값을 남겨 새 통합 문서의 기본 목록으로 쓴다.
  const CUSTOM_LISTS_LIMITS = Object.freeze({ lists: 20, items: 255, itemChars: 255 });
  const PROOF_DOM = Object.freeze({
    SHEET: Object.freeze({
      ignoreUppercase: "sheet-opt-proof-ignore-uppercase",
      ignoreNumbers: "sheet-opt-proof-ignore-numbers",
      ignoreAddresses: "sheet-opt-proof-ignore-addresses",
      flagRepeated: "sheet-opt-proof-flag-repeated",
      mainWordListOnly: "sheet-opt-proof-main-wordlist",
      language: "sheet-opt-proof-language",
    }),
    SLIDE: Object.freeze({
      ignoreUppercase: "slide-opt-proof-ignore-uppercase",
      ignoreNumbers: "slide-opt-proof-ignore-numbers",
      ignoreAddresses: "slide-opt-proof-ignore-addresses",
      flagRepeated: "slide-opt-proof-flag-repeated",
      mainWordListOnly: "slide-opt-proof-main-wordlist",
      checkTyping: "slide-opt-proof-check-typing",
      hideErrors: "slide-opt-proof-hide-errors",
      confusedWords: "slide-opt-proof-confused-words",
      markGrammar: "slide-opt-proof-mark-grammar",
    }),
  });
  const AUTO_CORRECT_DEFAULTS = Object.freeze({
    autoCorrectShowOptionsButton: true,
    autoCorrectTwoCaps: true,
    autoCorrectCap: true,
    autoCorrectWeekdays: true,
    autoCorrectCapsLock: true,
    autoCorrectKoreanEnglish: false,
    autoCorrectReplaceList: true,
    autoCorrectReplacements: DEFAULT_REPLACEMENTS,
    autoFormatHyperlinks: true,
    autoFormatTableRows: true,
    autoFormatCalcColumns: true,
  });
  const AC_FIELDS = Object.freeze([
    ["show-button", "autoCorrectShowOptionsButton"],
    ["two-caps", "autoCorrectTwoCaps"],
    ["cap", "autoCorrectCap"],
    ["weekdays", "autoCorrectWeekdays"],
    ["korean-english", "autoCorrectKoreanEnglish"],
    ["capslock", "autoCorrectCapsLock"],
    ["list", "autoCorrectReplaceList"],
    ["hyperlinks", "autoFormatHyperlinks"],
    ["table-rows", "autoFormatTableRows"],
    ["calc-columns", "autoFormatCalcColumns"],
  ]);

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

  const SHEET_ADV_DEFAULTS = Object.freeze({
    enterMoveEnabled: true,
    autoInsertDecimal: false,
    autoInsertDecimalPlaces: 2,
    fillHandleEnabled: true,
    overwriteAlert: true,
    allowDirectEdit: true,
    expandFormat: true,
    autoPercentEntry: true,
    autoCompleteEnabled: true,
    flashFillEnabled: true,
    intellimouseZoom: false,
    longOperationAlert: true,
    longOperationCellThreshold: 33554,
    useSystemSeparators: true,
    decimalSeparator: ".",
    thousandsSeparator: ",",
    cursorMovement: "logical",
    screenshotNoHyperlink: false,
    chartElementNameOnHover: true,
    chartDataValueOnHover: true,
    chartPropsNewWorkbook: true,
    chartScope: "current",
    chartPropsCurrentWorkbook: false,
    recentDocsShown: 25,
    quickRecentEnabled: false,
    quickRecentCount: 4,
    recentFoldersShown: 20,
    rulerUnit: "mm",
    showFormulaBar: true,
    disableHardwareAccel: false,
    commentsMode: "all",
    scrollBarsBetweenSheets: true,
    showSheetTabs: true,
    groupDatesInAutoFilter: true,
    objectsMode: "all",
    showRowColumnHeaders: true,
    showFormulas: false,
    sheetRightToLeft: false,
    showPageBreaks: false,
    outlineSymbols: true,
    gridlineColor: "auto",
    multiThreadCalc: true,
    calcThreads: 6,
    ignoreDde: false,
    updateLinks: true,
    a4Scale: false,
    use1904Date: false,
    saveExternalLinkValues: true,
    lotusMenuKeys: false,
    lotusHelpKeys: false,
    lotusTransitionEval: false,
    lotusTransitionEntry: false,
  });

  const SLIDE_ADV_DEFAULTS = Object.freeze({
    selectWordOnSelect: true,
    allowTextDragDrop: true,
    screenshotNoHyperlink: false,
    disableSmartArtUi: false,
    smartGuideFeedback: true,
    pasteAdjustFormat: true,
    showPasteOptionsButton: true,
    slidePasteOption: "targetTheme",
    openWith: "desktop",
    penSelectsContent: false,
    inkGesture: true,
    imageQuality: "presentation",
    imageResolution: "high",
    discardEditingData: false,
    noCompressImages: false,
    chartPropsAllNewPresentations: true,
    chartScope: "current",
    chartPropsCurrentPresentation: true,
    showVerticalRuler: false,
    disableHardwareAccel: false,
    disableSlideshowHwAccel: false,
    autoExtendDisplay: true,
    openView: "saved",
    showRightClickMenu: true,
    showPopupToolbar: true,
    promptKeepInk: true,
    printWhileWorking: true,
    printTrueTypeAsGraphics: false,
    printInsertedObjects: false,
    printHighQuality: false,
    printTransparentGraphics: false,
  });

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
    // 데이터 (PD-1173)
    pivotRefreshUndoDisabled: true,
    pivotRefreshUndoMinRowsK: 300,
    preferDataModel: false,
    dataModelUndoDisabled: true,
    dataModelUndoMinSizeMB: 8,
    disableDateAutoGroup: false,
    autoDataConversionAll: false,
    autoDataConversionLeadingZeros: false,
    autoDataConversionLongNumbers: false,
    autoDataConversionScientificE: false,
    autoDataConversionDates: false,
    notifyAutoDataConversion: true,
    ...PIVOT_LAYOUT_DEFAULTS,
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
    showFunctionScreenTips: true,
    showStartScreen: true,
    // 사용자 인터페이스 옵션
    miniToolbar: true,
    quickAnalysis: true,
    livePreview: true,
    // 빠른 실행 도구 모음 (PD-1149)
    showQuickToolbar: true,
    quickToolbarPosition: "above",
    quickCommands: DEFAULT_QUICK_COMMANDS,
    hiddenQuickCommands: Object.freeze([]),
    // 리본 사용자 지정 (PD-1148)
    ribbonCustomization: null,
    // 언어 교정 (PD-1166)
    ...AUTO_CORRECT_DEFAULTS,
    proofIgnoreUppercase: true,
    proofIgnoreNumbers: true,
    proofIgnoreAddresses: true,
    proofFlagRepeated: true,
    proofMainWordListOnly: false,
    proofLanguage: "ko-KR",
    // 고급 (PD-1170)
    ...SHEET_ADV_DEFAULTS,
    // 피벗 정렬 사용자 지정 목록 (PD-1180)
    customLists: Object.freeze([]),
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
    a11yScreenTipShortcuts: true,
    showStartScreen: true,
    // 사용자 인터페이스 옵션
    miniToolbar: true,
    livePreview: true,
    // 빠른 실행 도구 모음 (PD-1149)
    showQuickToolbar: true,
    quickToolbarPosition: "above",
    quickCommands: DEFAULT_QUICK_COMMANDS,
    hiddenQuickCommands: Object.freeze([]),
    // 리본 사용자 지정 (PD-1148)
    ribbonCustomization: null,
    // 언어 교정 (PD-1155)
    ...AUTO_CORRECT_DEFAULTS,
    proofIgnoreUppercase: true,
    proofIgnoreNumbers: true,
    proofIgnoreAddresses: true,
    proofFlagRepeated: true,
    proofMainWordListOnly: false,
    proofCheckTyping: false,
    proofHideErrors: true,
    proofConfusedWords: false,
    proofMarkGrammar: true,
    // 고급 (PD-1170)
    ...SLIDE_ADV_DEFAULTS,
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

  function cleanCustomListItems(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (out.length >= CUSTOM_LISTS_LIMITS.items) break;
      const text = cleanText(item, CUSTOM_LISTS_LIMITS.itemChars);
      if (!text) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(text);
    }
    return out;
  }

  function cleanCustomLists(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const list of raw) {
      if (out.length >= CUSTOM_LISTS_LIMITS.lists) break;
      const items = cleanCustomListItems(list);
      if (items.length === 0) continue;
      const key = items.map((item) => item.toLowerCase()).join("\u001f");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(items);
    }
    return out;
  }

  function cleanReplacements(raw) {
    if (!Array.isArray(raw)) return DEFAULT_REPLACEMENTS.map((item) => ({ ...item }));
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const from = cleanText(item.from, 32);
      const to = typeof item.to === "string" ? item.to.replace(/[\u0000-\u001f\u007f-\u009f]/g, "") : "";
      if (!from || !to || [...to].length > 32 || out.some((pair) => pair.from === from)) continue;
      out.push({ from, to });
      if (out.length >= 64) break;
    }
    return out;
  }

  function pickBool(src, key, fallback) {
    return typeof src[key] === "boolean" ? src[key] : fallback;
  }

  function pickEnum(src, key, allowed, fallback) {
    return allowed.has(src[key]) ? src[key] : fallback;
  }

  function normalizeSheetAdvanced(src) {
    const d = SHEET_ADV_DEFAULTS;
    return {
      enterMoveEnabled: pickBool(src, "enterMoveEnabled", d.enterMoveEnabled),
      autoInsertDecimal: pickBool(src, "autoInsertDecimal", d.autoInsertDecimal),
      autoInsertDecimalPlaces: inRangeInt(src.autoInsertDecimalPlaces, 0, 30, d.autoInsertDecimalPlaces),
      fillHandleEnabled: pickBool(src, "fillHandleEnabled", d.fillHandleEnabled),
      overwriteAlert: pickBool(src, "overwriteAlert", d.overwriteAlert),
      allowDirectEdit: pickBool(src, "allowDirectEdit", d.allowDirectEdit),
      expandFormat: pickBool(src, "expandFormat", d.expandFormat),
      autoPercentEntry: pickBool(src, "autoPercentEntry", d.autoPercentEntry),
      autoCompleteEnabled: pickBool(src, "autoCompleteEnabled", d.autoCompleteEnabled),
      flashFillEnabled: pickBool(src, "flashFillEnabled", d.flashFillEnabled),
      intellimouseZoom: pickBool(src, "intellimouseZoom", d.intellimouseZoom),
      longOperationAlert: pickBool(src, "longOperationAlert", d.longOperationAlert),
      longOperationCellThreshold: inRangeInt(src.longOperationCellThreshold, 1, 1000000, d.longOperationCellThreshold),
      useSystemSeparators: pickBool(src, "useSystemSeparators", d.useSystemSeparators),
      decimalSeparator: cleanText(src.decimalSeparator, 3) || d.decimalSeparator,
      thousandsSeparator: cleanText(src.thousandsSeparator, 3) || d.thousandsSeparator,
      cursorMovement: pickEnum(src, "cursorMovement", CURSOR_MOVES, d.cursorMovement),
      screenshotNoHyperlink: pickBool(src, "screenshotNoHyperlink", d.screenshotNoHyperlink),
      chartElementNameOnHover: pickBool(src, "chartElementNameOnHover", d.chartElementNameOnHover),
      chartDataValueOnHover: pickBool(src, "chartDataValueOnHover", d.chartDataValueOnHover),
      chartPropsNewWorkbook: pickBool(src, "chartPropsNewWorkbook", d.chartPropsNewWorkbook),
      chartScope: pickEnum(src, "chartScope", ADV_CURRENT_SCOPE, d.chartScope),
      chartPropsCurrentWorkbook: pickBool(src, "chartPropsCurrentWorkbook", d.chartPropsCurrentWorkbook),
      recentDocsShown: inRangeInt(src.recentDocsShown, 0, 50, d.recentDocsShown),
      quickRecentEnabled: pickBool(src, "quickRecentEnabled", d.quickRecentEnabled),
      quickRecentCount: inRangeInt(src.quickRecentCount, 0, 50, d.quickRecentCount),
      recentFoldersShown: inRangeInt(src.recentFoldersShown, 0, 50, d.recentFoldersShown),
      rulerUnit: pickEnum(src, "rulerUnit", SHEET_RULER_UNITS, d.rulerUnit),
      showFormulaBar: pickBool(src, "showFormulaBar", d.showFormulaBar),
      disableHardwareAccel: pickBool(src, "disableHardwareAccel", d.disableHardwareAccel),
      commentsMode: pickEnum(src, "commentsMode", COMMENTS_MODES, d.commentsMode),
      scrollBarsBetweenSheets: pickBool(src, "scrollBarsBetweenSheets", d.scrollBarsBetweenSheets),
      showSheetTabs: pickBool(src, "showSheetTabs", d.showSheetTabs),
      groupDatesInAutoFilter: pickBool(src, "groupDatesInAutoFilter", d.groupDatesInAutoFilter),
      objectsMode: pickEnum(src, "objectsMode", OBJECTS_MODES, d.objectsMode),
      showRowColumnHeaders: pickBool(src, "showRowColumnHeaders", d.showRowColumnHeaders),
      showFormulas: pickBool(src, "showFormulas", d.showFormulas),
      sheetRightToLeft: pickBool(src, "sheetRightToLeft", d.sheetRightToLeft),
      showPageBreaks: pickBool(src, "showPageBreaks", d.showPageBreaks),
      outlineSymbols: pickBool(src, "outlineSymbols", d.outlineSymbols),
      gridlineColor: pickEnum(src, "gridlineColor", GRIDLINE_COLORS, d.gridlineColor),
      multiThreadCalc: pickBool(src, "multiThreadCalc", d.multiThreadCalc),
      calcThreads: inRangeInt(src.calcThreads, 1, 64, d.calcThreads),
      ignoreDde: pickBool(src, "ignoreDde", d.ignoreDde),
      updateLinks: pickBool(src, "updateLinks", d.updateLinks),
      a4Scale: pickBool(src, "a4Scale", d.a4Scale),
      use1904Date: pickBool(src, "use1904Date", d.use1904Date),
      saveExternalLinkValues: pickBool(src, "saveExternalLinkValues", d.saveExternalLinkValues),
      lotusMenuKeys: pickBool(src, "lotusMenuKeys", d.lotusMenuKeys),
      lotusHelpKeys: pickBool(src, "lotusHelpKeys", d.lotusHelpKeys),
      lotusTransitionEval: pickBool(src, "lotusTransitionEval", d.lotusTransitionEval),
      lotusTransitionEntry: pickBool(src, "lotusTransitionEntry", d.lotusTransitionEntry),
    };
  }

  function normalizeSlideAdvanced(src) {
    const d = SLIDE_ADV_DEFAULTS;
    return {
      selectWordOnSelect: pickBool(src, "selectWordOnSelect", d.selectWordOnSelect),
      allowTextDragDrop: pickBool(src, "allowTextDragDrop", d.allowTextDragDrop),
      screenshotNoHyperlink: pickBool(src, "screenshotNoHyperlink", d.screenshotNoHyperlink),
      disableSmartArtUi: pickBool(src, "disableSmartArtUi", d.disableSmartArtUi),
      smartGuideFeedback: pickBool(src, "smartGuideFeedback", d.smartGuideFeedback),
      pasteAdjustFormat: pickBool(src, "pasteAdjustFormat", d.pasteAdjustFormat),
      showPasteOptionsButton: pickBool(src, "showPasteOptionsButton", d.showPasteOptionsButton),
      slidePasteOption: pickEnum(src, "slidePasteOption", SLIDE_PASTE_OPTIONS, d.slidePasteOption),
      openWith: pickEnum(src, "openWith", SLIDE_OPEN_WITH, d.openWith),
      penSelectsContent: pickBool(src, "penSelectsContent", d.penSelectsContent),
      inkGesture: pickBool(src, "inkGesture", d.inkGesture),
      imageQuality: pickEnum(src, "imageQuality", SLIDE_IMAGE_QUALITIES, d.imageQuality),
      imageResolution: pickEnum(src, "imageResolution", SLIDE_IMAGE_RESOLUTIONS, d.imageResolution),
      discardEditingData: pickBool(src, "discardEditingData", d.discardEditingData),
      noCompressImages: pickBool(src, "noCompressImages", d.noCompressImages),
      chartPropsAllNewPresentations: pickBool(src, "chartPropsAllNewPresentations", d.chartPropsAllNewPresentations),
      chartScope: pickEnum(src, "chartScope", ADV_CURRENT_SCOPE, d.chartScope),
      chartPropsCurrentPresentation: pickBool(src, "chartPropsCurrentPresentation", d.chartPropsCurrentPresentation),
      showVerticalRuler: pickBool(src, "showVerticalRuler", d.showVerticalRuler),
      disableHardwareAccel: pickBool(src, "disableHardwareAccel", d.disableHardwareAccel),
      disableSlideshowHwAccel: pickBool(src, "disableSlideshowHwAccel", d.disableSlideshowHwAccel),
      autoExtendDisplay: pickBool(src, "autoExtendDisplay", d.autoExtendDisplay),
      openView: pickEnum(src, "openView", SLIDE_OPEN_VIEWS, d.openView),
      showRightClickMenu: pickBool(src, "showRightClickMenu", d.showRightClickMenu),
      showPopupToolbar: pickBool(src, "showPopupToolbar", d.showPopupToolbar),
      promptKeepInk: pickBool(src, "promptKeepInk", d.promptKeepInk),
      printWhileWorking: pickBool(src, "printWhileWorking", d.printWhileWorking),
      printTrueTypeAsGraphics: pickBool(src, "printTrueTypeAsGraphics", d.printTrueTypeAsGraphics),
      printInsertedObjects: pickBool(src, "printInsertedObjects", d.printInsertedObjects),
      printHighQuality: pickBool(src, "printHighQuality", d.printHighQuality),
      printTransparentGraphics: pickBool(src, "printTransparentGraphics", d.printTransparentGraphics),
    };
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
      pivotRefreshUndoDisabled: typeof src.pivotRefreshUndoDisabled === "boolean" ? src.pivotRefreshUndoDisabled : SHEET_DEFAULTS.pivotRefreshUndoDisabled,
      pivotRefreshUndoMinRowsK: inRangeInt(src.pivotRefreshUndoMinRowsK, 1, 1000000, SHEET_DEFAULTS.pivotRefreshUndoMinRowsK),
      preferDataModel: typeof src.preferDataModel === "boolean" ? src.preferDataModel : SHEET_DEFAULTS.preferDataModel,
      dataModelUndoDisabled: typeof src.dataModelUndoDisabled === "boolean" ? src.dataModelUndoDisabled : SHEET_DEFAULTS.dataModelUndoDisabled,
      dataModelUndoMinSizeMB: inRangeInt(src.dataModelUndoMinSizeMB, 1, 1024, SHEET_DEFAULTS.dataModelUndoMinSizeMB),
      disableDateAutoGroup: typeof src.disableDateAutoGroup === "boolean" ? src.disableDateAutoGroup : SHEET_DEFAULTS.disableDateAutoGroup,
      autoDataConversionAll: typeof src.autoDataConversionAll === "boolean" ? src.autoDataConversionAll : SHEET_DEFAULTS.autoDataConversionAll,
      autoDataConversionLeadingZeros: typeof src.autoDataConversionLeadingZeros === "boolean" ? src.autoDataConversionLeadingZeros : SHEET_DEFAULTS.autoDataConversionLeadingZeros,
      autoDataConversionLongNumbers: typeof src.autoDataConversionLongNumbers === "boolean" ? src.autoDataConversionLongNumbers : SHEET_DEFAULTS.autoDataConversionLongNumbers,
      autoDataConversionScientificE: typeof src.autoDataConversionScientificE === "boolean" ? src.autoDataConversionScientificE : SHEET_DEFAULTS.autoDataConversionScientificE,
      autoDataConversionDates: typeof src.autoDataConversionDates === "boolean" ? src.autoDataConversionDates : SHEET_DEFAULTS.autoDataConversionDates,
      notifyAutoDataConversion: typeof src.notifyAutoDataConversion === "boolean" ? src.notifyAutoDataConversion : SHEET_DEFAULTS.notifyAutoDataConversion,
      pivotDefaultSubtotals: PIVOT_LAYOUT_SUBTOTALS.has(src.pivotDefaultSubtotals)
        ? src.pivotDefaultSubtotals
        : SHEET_DEFAULTS.pivotDefaultSubtotals,
      pivotDefaultIncludeFiltered: src.pivotDefaultIncludeFiltered === true,
      pivotDefaultGrandTotals: PIVOT_LAYOUT_GRAND_TOTALS.has(src.pivotDefaultGrandTotals)
        ? src.pivotDefaultGrandTotals
        : SHEET_DEFAULTS.pivotDefaultGrandTotals,
      pivotDefaultReportLayout: PIVOT_LAYOUT_REPORTS.has(src.pivotDefaultReportLayout)
        ? src.pivotDefaultReportLayout
        : SHEET_DEFAULTS.pivotDefaultReportLayout,
      pivotDefaultRepeatLabels: src.pivotDefaultRepeatLabels === true,
      pivotDefaultBlankRows: src.pivotDefaultBlankRows === true,
      enterMoveDir: ENTER_DIRS.has(src.enterMoveDir) ? src.enterMoveDir : SHEET_DEFAULTS.enterMoveDir,
      showGridlines: typeof src.showGridlines === "boolean" ? src.showGridlines : SHEET_DEFAULTS.showGridlines,
      showZeros: typeof src.showZeros === "boolean" ? src.showZeros : SHEET_DEFAULTS.showZeros,
      autoRecoverMinutes: inRangeInt(src.autoRecoverMinutes, 1, 120, SHEET_DEFAULTS.autoRecoverMinutes),
      defaultSaveFormat: SHEET_SAVE_FORMATS.has(src.defaultSaveFormat) ? src.defaultSaveFormat : SHEET_DEFAULTS.defaultSaveFormat,
      a11yLiveCheck: typeof src.a11yLiveCheck === "boolean" ? src.a11yLiveCheck : SHEET_DEFAULTS.a11yLiveCheck,
      a11ySound: typeof src.a11ySound === "boolean" ? src.a11ySound : SHEET_DEFAULTS.a11ySound,
      a11ySoundScheme: SOUND_SCHEMES.has(src.a11ySoundScheme) ? src.a11ySoundScheme : SHEET_DEFAULTS.a11ySoundScheme,
      a11yAnimation: typeof src.a11yAnimation === "boolean" ? src.a11yAnimation : SHEET_DEFAULTS.a11yAnimation,
      showFunctionScreenTips: typeof src.showFunctionScreenTips === "boolean" ? src.showFunctionScreenTips : SHEET_DEFAULTS.showFunctionScreenTips,
      showStartScreen: typeof src.showStartScreen === "boolean" ? src.showStartScreen : SHEET_DEFAULTS.showStartScreen,
      miniToolbar: src.miniToolbar !== false,
      quickAnalysis: src.quickAnalysis !== false,
      livePreview: src.livePreview !== false,
      showQuickToolbar: typeof src.showQuickToolbar === "boolean" ? src.showQuickToolbar : SHEET_DEFAULTS.showQuickToolbar,
      quickToolbarPosition: QUICK_TOOLBAR_POSITIONS.has(src.quickToolbarPosition) ? src.quickToolbarPosition : SHEET_DEFAULTS.quickToolbarPosition,
      quickCommands: quick.quickCommands,
      hiddenQuickCommands: quick.hiddenQuickCommands,
      ribbonCustomization:
        host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__?.normalizeRibbonCustomization?.("SHEET", src.ribbonCustomization) ?? null,
      autoCorrectShowOptionsButton: src.autoCorrectShowOptionsButton !== false,
      autoCorrectTwoCaps: src.autoCorrectTwoCaps !== false,
      autoCorrectCap: src.autoCorrectCap !== false,
      autoCorrectWeekdays: src.autoCorrectWeekdays !== false,
      autoCorrectCapsLock: src.autoCorrectCapsLock !== false,
      autoCorrectKoreanEnglish: src.autoCorrectKoreanEnglish === true,
      autoCorrectReplaceList: src.autoCorrectReplaceList !== false,
      autoCorrectReplacements: cleanReplacements(src.autoCorrectReplacements),
      autoFormatHyperlinks: src.autoFormatHyperlinks !== false,
      autoFormatTableRows: src.autoFormatTableRows !== false,
      autoFormatCalcColumns: src.autoFormatCalcColumns !== false,
      proofIgnoreUppercase: src.proofIgnoreUppercase !== false,
      proofIgnoreNumbers: src.proofIgnoreNumbers !== false,
      proofIgnoreAddresses: src.proofIgnoreAddresses !== false,
      proofFlagRepeated: src.proofFlagRepeated !== false,
      proofMainWordListOnly: src.proofMainWordListOnly === true,
      proofLanguage: PROOF_LANGUAGES.has(src.proofLanguage) ? src.proofLanguage : "ko-KR",
      ...normalizeSheetAdvanced(src),
      customLists: cleanCustomLists(src.customLists),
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
      a11yScreenTipShortcuts: typeof src.a11yScreenTipShortcuts === "boolean" ? src.a11yScreenTipShortcuts : SLIDE_DEFAULTS.a11yScreenTipShortcuts,
      showStartScreen: typeof src.showStartScreen === "boolean" ? src.showStartScreen : SLIDE_DEFAULTS.showStartScreen,
      miniToolbar: src.miniToolbar !== false,
      livePreview: src.livePreview !== false,
      showQuickToolbar: typeof src.showQuickToolbar === "boolean" ? src.showQuickToolbar : SLIDE_DEFAULTS.showQuickToolbar,
      quickToolbarPosition: QUICK_TOOLBAR_POSITIONS.has(src.quickToolbarPosition) ? src.quickToolbarPosition : SLIDE_DEFAULTS.quickToolbarPosition,
      quickCommands: quick.quickCommands,
      hiddenQuickCommands: quick.hiddenQuickCommands,
      ribbonCustomization:
        host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__?.normalizeRibbonCustomization?.("SLIDE", src.ribbonCustomization) ?? null,
      autoCorrectShowOptionsButton: src.autoCorrectShowOptionsButton !== false,
      autoCorrectTwoCaps: src.autoCorrectTwoCaps !== false,
      autoCorrectCap: src.autoCorrectCap !== false,
      autoCorrectWeekdays: src.autoCorrectWeekdays !== false,
      autoCorrectCapsLock: src.autoCorrectCapsLock !== false,
      autoCorrectKoreanEnglish: src.autoCorrectKoreanEnglish === true,
      autoCorrectReplaceList: src.autoCorrectReplaceList !== false,
      autoCorrectReplacements: cleanReplacements(src.autoCorrectReplacements),
      autoFormatHyperlinks: src.autoFormatHyperlinks !== false,
      autoFormatTableRows: src.autoFormatTableRows !== false,
      autoFormatCalcColumns: src.autoFormatCalcColumns !== false,
      proofIgnoreUppercase: src.proofIgnoreUppercase !== false,
      proofIgnoreNumbers: src.proofIgnoreNumbers !== false,
      proofIgnoreAddresses: src.proofIgnoreAddresses !== false,
      proofFlagRepeated: src.proofFlagRepeated !== false,
      proofMainWordListOnly: src.proofMainWordListOnly === true,
      proofCheckTyping: src.proofCheckTyping === true,
      proofHideErrors: src.proofHideErrors !== false,
      proofConfusedWords: src.proofConfusedWords === true,
      proofMarkGrammar: src.proofMarkGrammar !== false,
      ...normalizeSlideAdvanced(src),
    };
  }

  let sheetCached = null;
  let workbookCustomLists = [];
  let sheetFontSyncGuard = false;
  let slideCached = null;
  let sheetRibbonCustomizer = null;
  let slideRibbonCustomizer = null;
  let sheetQuickController = null;
  let slideQuickController = null;
  let sheetProofingController = null;
  let slideProofingController = null;
  let sheetLayoutController = null;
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

  function syncProofingDomOptions(root, o, moduleCode) {
    root.dataset.eoAutoCorrectShowOptionsButton = String(o.autoCorrectShowOptionsButton);
    root.dataset.eoAutoCorrectTwoCaps = String(o.autoCorrectTwoCaps);
    root.dataset.eoAutoCorrectCap = String(o.autoCorrectCap);
    root.dataset.eoAutoCorrectWeekdays = String(o.autoCorrectWeekdays);
    root.dataset.eoAutoCorrectCapsLock = String(o.autoCorrectCapsLock);
    root.dataset.eoAutoCorrectKoreanEnglish = String(o.autoCorrectKoreanEnglish);
    root.dataset.eoAutoCorrectReplaceList = String(o.autoCorrectReplaceList);
    root.dataset.eoAutoFormatHyperlinks = String(o.autoFormatHyperlinks);
    root.dataset.eoAutoFormatTableRows = String(o.autoFormatTableRows);
    root.dataset.eoAutoFormatCalcColumns = String(o.autoFormatCalcColumns);
    root.dataset.eoProofIgnoreUppercase = String(o.proofIgnoreUppercase);
    root.dataset.eoProofIgnoreNumbers = String(o.proofIgnoreNumbers);
    root.dataset.eoProofIgnoreAddresses = String(o.proofIgnoreAddresses);
    root.dataset.eoProofFlagRepeated = String(o.proofFlagRepeated);
    root.dataset.eoProofMainWordListOnly = String(o.proofMainWordListOnly);
    if (moduleCode === "SHEET") {
      root.dataset.eoProofLanguage = o.proofLanguage;
    } else {
      root.dataset.eoProofCheckTyping = String(o.proofCheckTyping);
      root.dataset.eoProofHideErrors = String(o.proofHideErrors);
      root.dataset.eoProofConfusedWords = String(o.proofConfusedWords);
      root.dataset.eoProofMarkGrammar = String(o.proofMarkGrammar);
    }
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
      root.dataset.eoFnScreenTips = String(o.showFunctionScreenTips);
      root.dataset.eoShowStartScreen = String(o.showStartScreen);
      root.dataset.eoMiniToolbar = String(o.miniToolbar);
      root.dataset.eoQuickAnalysis = String(o.quickAnalysis);
      root.dataset.eoLivePreview = String(o.livePreview);
      syncProofingDomOptions(root, o, "SHEET");
      root.dataset.eoAdvEnterEnabled = String(o.enterMoveEnabled);
      root.dataset.eoAdvShowFormulas = String(o.showFormulas);
      root.dataset.eoAdvAutoDecimal = String(o.autoInsertDecimal);
      root.dataset.eoAdvFillHandle = String(o.fillHandleEnabled);
      root.dataset.eoAdvShowZeros = String(o.showZeros);
      root.dataset.eoAdvRulerUnit = o.rulerUnit;
      root.dataset.eoAdvCommentsMode = o.commentsMode;
      root.dataset.eoAdvGridlineColor = o.gridlineColor;
      root.dataset.eoAdvMultiThreadCalc = String(o.multiThreadCalc);
      root.dataset.eoAdvCalcThreads = String(o.calcThreads);
      root.dataset.eoAdvUse1904Date = String(o.use1904Date);
      root.dataset.eoDataPivotRefreshUndo = String(o.pivotRefreshUndoDisabled);
      root.dataset.eoDataPivotRefreshUndoMinRowsK = String(o.pivotRefreshUndoMinRowsK);
      root.dataset.eoDataPreferModel = String(o.preferDataModel);
      root.dataset.eoDataModelUndo = String(o.dataModelUndoDisabled);
      root.dataset.eoDataModelUndoMinSizeMB = String(o.dataModelUndoMinSizeMB);
      root.dataset.eoDataDisableDateAutoGroup = String(o.disableDateAutoGroup);
      root.dataset.eoDataAutoConversionAll = String(o.autoDataConversionAll);
      root.dataset.eoDataAutoConversionLeadingZeros = String(o.autoDataConversionLeadingZeros);
      root.dataset.eoDataAutoConversionLongNumbers = String(o.autoDataConversionLongNumbers);
      root.dataset.eoDataAutoConversionScientificE = String(o.autoDataConversionScientificE);
      root.dataset.eoDataAutoConversionDates = String(o.autoDataConversionDates);
      root.dataset.eoDataNotifyAutoConversion = String(o.notifyAutoDataConversion);
      root.dataset.eoDataPivotLayoutSubtotals = o.pivotDefaultSubtotals;
      root.dataset.eoDataPivotLayoutIncludeFiltered = String(o.pivotDefaultIncludeFiltered);
      root.dataset.eoDataPivotLayoutGrandTotals = o.pivotDefaultGrandTotals;
      root.dataset.eoDataPivotLayoutReportLayout = o.pivotDefaultReportLayout;
      root.dataset.eoDataPivotLayoutRepeatLabels = String(o.pivotDefaultRepeatLabels);
      root.dataset.eoDataPivotLayoutBlankRows = String(o.pivotDefaultBlankRows);
    } else if (moduleCode === "SLIDE") {
      const o = getSlideOptions();
      root.dataset.eoA11yLive = String(o.a11yLiveCheck);
      root.dataset.eoA11ySound = String(o.a11ySound);
      root.dataset.eoA11ySoundScheme = o.a11ySoundScheme;
      root.dataset.eoReduceMotion = "false";
      root.dataset.eoScreentipShortcuts = String(o.a11yScreenTipShortcuts);
      root.dataset.eoShowStartScreen = String(o.showStartScreen);
      root.dataset.eoMiniToolbar = String(o.miniToolbar);
      root.dataset.eoLivePreview = String(o.livePreview);
      syncProofingDomOptions(root, o, "SLIDE");
      root.dataset.eoAdvShowRightClickMenu = String(o.showRightClickMenu);
      root.dataset.eoAdvShowPopupToolbar = String(o.showPopupToolbar);
      root.dataset.eoAdvPromptKeepInk = String(o.promptKeepInk);
      root.dataset.eoAdvEndBlack = String(o.endWithBlackSlide);
      root.dataset.eoAdvImageQuality = o.imageQuality;
      root.dataset.eoAdvOpenView = o.openView;
      root.dataset.eoAdvShowVerticalRuler = String(o.showVerticalRuler);
      root.dataset.eoAdvAutoExtendDisplay = String(o.autoExtendDisplay);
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
    const liveView = host.__CONSORSOFFICE_SHEET_VIEW_OPTIONS_LIVE__;
    liveView?.setFormulasShown?.(opts.showFormulas);
    liveView?.setHeadingsShown?.(opts.showRowColumnHeaders);
    liveView?.setFormulaBarShown?.(opts.showFormulaBar);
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

  function syncSheetDataDependents(document) {
    const refreshUndo = document.getElementById("sheet-opt-data-pivot-refresh-undo");
    const pivotRows = document.getElementById("sheet-opt-data-pivot-rows");
    if (pivotRows) pivotRows.disabled = !refreshUndo?.checked;
    const modelUndo = document.getElementById("sheet-opt-data-model-undo");
    const modelMB = document.getElementById("sheet-opt-data-model-mb");
    if (modelMB) modelMB.disabled = !modelUndo?.checked;
    const autoAll = document.getElementById("sheet-opt-data-auto-all");
    for (const id of [
      "sheet-opt-data-auto-leading-zeros",
      "sheet-opt-data-auto-long-numbers",
      "sheet-opt-data-auto-scientific-e",
      "sheet-opt-data-auto-dates",
    ]) {
      const cb = document.getElementById(id);
      if (cb) cb.disabled = Boolean(autoAll?.checked);
    }
  }

  function syncSheetDataForm(document, kit, o) {
    const checks = [
      ["sheet-opt-data-pivot-refresh-undo", "pivotRefreshUndoDisabled"],
      ["sheet-opt-data-prefer-model", "preferDataModel"],
      ["sheet-opt-data-model-undo", "dataModelUndoDisabled"],
      ["sheet-opt-data-disable-date-group", "disableDateAutoGroup"],
      ["sheet-opt-data-auto-all", "autoDataConversionAll"],
      ["sheet-opt-data-auto-leading-zeros", "autoDataConversionLeadingZeros"],
      ["sheet-opt-data-auto-long-numbers", "autoDataConversionLongNumbers"],
      ["sheet-opt-data-auto-scientific-e", "autoDataConversionScientificE"],
      ["sheet-opt-data-auto-dates", "autoDataConversionDates"],
      ["sheet-opt-data-notify-auto", "notifyAutoDataConversion"],
    ];
    for (const [id, key] of checks) kit.setChecked(id, o[key]);
    kit.setVal("sheet-opt-data-pivot-rows", String(o.pivotRefreshUndoMinRowsK));
    kit.setVal("sheet-opt-data-model-mb", String(o.dataModelUndoMinSizeMB));
    for (const id of [
      "sheet-opt-data-analysis-addins",
      "sheet-opt-data-legacy-access",
      "sheet-opt-data-legacy-odata",
      "sheet-opt-data-legacy-web",
      "sheet-opt-data-legacy-xml",
      "sheet-opt-data-legacy-text",
      "sheet-opt-data-legacy-dataconn",
      "sheet-opt-data-legacy-sql",
      "sheet-opt-data-legacy-query",
    ]) {
      const cb = document.getElementById(id);
      if (cb) cb.checked = false;
    }
    syncSheetDataDependents(document);
  }

  function readSheetDataForm(kit) {
    return {
      pivotRefreshUndoDisabled: kit.checked("sheet-opt-data-pivot-refresh-undo"),
      pivotRefreshUndoMinRowsK: kit.val("sheet-opt-data-pivot-rows"),
      preferDataModel: kit.checked("sheet-opt-data-prefer-model"),
      dataModelUndoDisabled: kit.checked("sheet-opt-data-model-undo"),
      dataModelUndoMinSizeMB: kit.val("sheet-opt-data-model-mb"),
      disableDateAutoGroup: kit.checked("sheet-opt-data-disable-date-group"),
      autoDataConversionAll: kit.checked("sheet-opt-data-auto-all"),
      autoDataConversionLeadingZeros: kit.checked("sheet-opt-data-auto-leading-zeros"),
      autoDataConversionLongNumbers: kit.checked("sheet-opt-data-auto-long-numbers"),
      autoDataConversionScientificE: kit.checked("sheet-opt-data-auto-scientific-e"),
      autoDataConversionDates: kit.checked("sheet-opt-data-auto-dates"),
      notifyAutoDataConversion: kit.checked("sheet-opt-data-notify-auto"),
    };
  }

  function syncAddinsForm(document, kit, module) {
    const prefix = module === "SLIDE" ? "slide-opt" : "sheet-opt";
    const first = document.getElementById(`${prefix}-addins-manage`)?.querySelector?.("option");
    if (!first) return;
    kit?.setSelect?.(`${prefix}-addins-manage`, first.value);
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
    kit.setChecked("sheet-opt-gridlines", liveGrid !== undefined ? Boolean(liveGrid) : o.showGridlines);
    kit.setChecked("sheet-opt-show-zeros", o.showZeros);
    kit.setVal("sheet-opt-autorecover-min", String(o.autoRecoverMinutes));
    kit.setSelect("sheet-opt-save-fmt", o.defaultSaveFormat);
    kit.setChecked("sheet-opt-a11y-live", o.a11yLiveCheck);
    kit.setChecked("sheet-opt-a11y-sound", o.a11ySound);
    kit.setSelect("sheet-opt-a11y-sound-scheme", o.a11ySoundScheme);
    syncSoundSchemeControl(document, "sheet-opt-a11y-sound", "sheet-opt-a11y-sound-scheme");
    kit.setChecked("sheet-opt-a11y-animation", o.a11yAnimation);
    kit.setChecked("sheet-opt-a11y-fn-screentips", o.showFunctionScreenTips);
    kit.setChecked("sheet-opt-a11y-start-screen", o.showStartScreen);
    kit.setChecked("sheet-opt-mini-toolbar", o.miniToolbar);
    kit.setChecked("sheet-opt-quick-analysis", o.quickAnalysis);
    kit.setChecked("sheet-opt-live-preview", o.livePreview);
    setSheetA11yFontSelect(document, kit, fontSizePt);
    syncSheetAdvancedForm(document, kit, o);
    syncAddinsForm(document, kit, "SHEET");
    syncSheetDataForm(document, kit, o);
  }

  function syncSlideForm(document, kit) {
    const o = getSlideOptions();
    kit.setVal("slide-opt-user-name", o.userName);
    kit.setVal("slide-opt-user-initials", o.userInitials);
    kit.setSelect("slide-opt-aspect", o.defaultAspect);
    kit.setSelect("slide-opt-save-fmt", o.defaultSaveFormat);
    kit.setVal("slide-opt-autorecover-min", String(o.autoRecoverMinutes));
    kit.setChecked("slide-opt-a11y-live", o.a11yLiveCheck);
    kit.setChecked("slide-opt-a11y-sound", o.a11ySound);
    kit.setSelect("slide-opt-a11y-sound-scheme", o.a11ySoundScheme);
    syncSoundSchemeControl(document, "slide-opt-a11y-sound", "slide-opt-a11y-sound-scheme");
    kit.setChecked("slide-opt-a11y-shortcuts", o.a11yScreenTipShortcuts);
    kit.setChecked("slide-opt-a11y-start-screen", o.showStartScreen);
    kit.setChecked("slide-opt-mini-toolbar", o.miniToolbar);
    kit.setChecked("slide-opt-live-preview", o.livePreview);
    syncSlideAdvancedForm(document, kit, o);
    syncAddinsForm(document, kit, "SLIDE");
  }

  function syncSlideProofDependents(doc) {
    const checkTyping = doc.getElementById(PROOF_DOM.SLIDE.checkTyping);
    const hideErrors = doc.getElementById(PROOF_DOM.SLIDE.hideErrors);
    if (hideErrors) hideErrors.disabled = !checkTyping?.checked;
  }

  function bindPairedCheckbox(doc, kit, firstId, secondId) {
    let busy = false;
    const sync = (srcId, dstId) => {
      if (busy) return;
      const src = doc.getElementById(srcId);
      const dst = doc.getElementById(dstId);
      if (!src || !dst || dst.checked === src.checked) return;
      busy = true;
      try {
        kit.setChecked(dstId, src.checked);
      } finally {
        busy = false;
      }
    };
    doc.getElementById(firstId)?.addEventListener("change", () => sync(firstId, secondId));
    doc.getElementById(secondId)?.addEventListener("change", () => sync(secondId, firstId));
  }

  function setRadioGroup(document, name, value) {
    for (const input of document.querySelectorAll?.(`input[name="${name}"]`) || []) {
      input.checked = input.value === value;
    }
  }

  function readRadioGroup(document, name, fallback) {
    for (const input of document.querySelectorAll?.(`input[name="${name}"]`) || []) {
      if (input.checked) return input.value;
    }
    return fallback;
  }

  function syncSheetAdvancedDependents(document) {
    const enterCb = document.getElementById("sheet-opt-enter-enabled");
    const dirSel = document.getElementById("sheet-opt-enter-dir");
    if (dirSel) {
      dirSel.disabled = !enterCb?.checked;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(dirSel);
    }
    const decCb = document.getElementById("sheet-opt-auto-decimal");
    const places = document.getElementById("sheet-opt-decimal-places");
    if (places) places.disabled = !decCb?.checked;
    const quickCb = document.getElementById("sheet-opt-quick-recent");
    const quickCount = document.getElementById("sheet-opt-quick-recent-count");
    if (quickCount) quickCount.disabled = !quickCb?.checked;
  }

  function syncSheetAdvancedForm(document, kit, o) {
    const checkboxes = [
      ["sheet-opt-enter-enabled", "enterMoveEnabled"],
      ["sheet-opt-auto-decimal", "autoInsertDecimal"],
      ["sheet-opt-fill-handle", "fillHandleEnabled"],
      ["sheet-opt-overwrite-alert", "overwriteAlert"],
      ["sheet-opt-direct-edit", "allowDirectEdit"],
      ["sheet-opt-expand-format", "expandFormat"],
      ["sheet-opt-auto-percent", "autoPercentEntry"],
      ["sheet-opt-auto-complete", "autoCompleteEnabled"],
      ["sheet-opt-flash-fill", "flashFillEnabled"],
      ["sheet-opt-intellimouse-zoom", "intellimouseZoom"],
      ["sheet-opt-long-op-alert", "longOperationAlert"],
      ["sheet-opt-system-separators", "useSystemSeparators"],
      ["sheet-opt-screenshot-hyperlink", "screenshotNoHyperlink"],
      ["sheet-opt-chart-name-hover", "chartElementNameOnHover"],
      ["sheet-opt-chart-value-hover", "chartDataValueOnHover"],
      ["sheet-opt-chart-props-new", "chartPropsNewWorkbook"],
      ["sheet-opt-chart-props-current", "chartPropsCurrentWorkbook"],
      ["sheet-opt-quick-recent", "quickRecentEnabled"],
      ["sheet-opt-formula-bar", "showFormulaBar"],
      ["sheet-opt-adv-function-screentips", "showFunctionScreenTips"],
      ["sheet-opt-hardware-accel", "disableHardwareAccel"],
      ["sheet-opt-scroll-bars", "scrollBarsBetweenSheets"],
      ["sheet-opt-sheet-tabs", "showSheetTabs"],
      ["sheet-opt-group-dates", "groupDatesInAutoFilter"],
      ["sheet-opt-headings", "showRowColumnHeaders"],
      ["sheet-opt-show-formulas", "showFormulas"],
      ["sheet-opt-sheet-rtl", "sheetRightToLeft"],
      ["sheet-opt-page-breaks", "showPageBreaks"],
      ["sheet-opt-outline-symbols", "outlineSymbols"],
      ["sheet-opt-multi-thread-calc", "multiThreadCalc"],
      ["sheet-opt-ignore-dde", "ignoreDde"],
      ["sheet-opt-update-links", "updateLinks"],
      ["sheet-opt-a4-scale", "a4Scale"],
      ["sheet-opt-1904-date", "use1904Date"],
      ["sheet-opt-external-link-values", "saveExternalLinkValues"],
      ["sheet-opt-lotus-menu-keys", "lotusMenuKeys"],
      ["sheet-opt-lotus-help-keys", "lotusHelpKeys"],
      ["sheet-opt-lotus-transition-eval", "lotusTransitionEval"],
      ["sheet-opt-lotus-transition-entry", "lotusTransitionEntry"],
    ];
    for (const [id, key] of checkboxes) kit.setChecked(id, o[key]);
    kit.setVal("sheet-opt-decimal-places", String(o.autoInsertDecimalPlaces));
    kit.setVal("sheet-opt-long-op-cells", String(o.longOperationCellThreshold));
    kit.setVal("sheet-opt-decimal-sep", o.decimalSeparator);
    kit.setVal("sheet-opt-thousands-sep", o.thousandsSeparator);
    kit.setVal("sheet-opt-recent-docs", String(o.recentDocsShown));
    kit.setVal("sheet-opt-quick-recent-count", String(o.quickRecentCount));
    kit.setVal("sheet-opt-recent-folders", String(o.recentFoldersShown));
    kit.setVal("sheet-opt-calc-threads", String(o.calcThreads));
    kit.setSelect("sheet-opt-ruler-unit", o.rulerUnit);
    kit.setSelect("sheet-opt-gridline-color", o.gridlineColor);
    kit.setSelect("sheet-opt-chart-scope", o.chartScope);
    setRadioGroup(document, "sheet-opt-cursor-move", o.cursorMovement);
    setRadioGroup(document, "sheet-opt-comments-mode", o.commentsMode);
    setRadioGroup(document, "sheet-opt-objects-mode", o.objectsMode);
    syncSheetAdvancedDependents(document);
  }

  function readSheetAdvancedForm(document, kit) {
    return {
      enterMoveEnabled: kit.checked("sheet-opt-enter-enabled"),
      enterMoveDir: kit.val("sheet-opt-enter-dir"),
      autoInsertDecimal: kit.checked("sheet-opt-auto-decimal"),
      autoInsertDecimalPlaces: kit.val("sheet-opt-decimal-places"),
      fillHandleEnabled: kit.checked("sheet-opt-fill-handle"),
      overwriteAlert: kit.checked("sheet-opt-overwrite-alert"),
      allowDirectEdit: kit.checked("sheet-opt-direct-edit"),
      expandFormat: kit.checked("sheet-opt-expand-format"),
      autoPercentEntry: kit.checked("sheet-opt-auto-percent"),
      autoCompleteEnabled: kit.checked("sheet-opt-auto-complete"),
      flashFillEnabled: kit.checked("sheet-opt-flash-fill"),
      intellimouseZoom: kit.checked("sheet-opt-intellimouse-zoom"),
      longOperationAlert: kit.checked("sheet-opt-long-op-alert"),
      longOperationCellThreshold: kit.val("sheet-opt-long-op-cells"),
      useSystemSeparators: kit.checked("sheet-opt-system-separators"),
      decimalSeparator: kit.val("sheet-opt-decimal-sep"),
      thousandsSeparator: kit.val("sheet-opt-thousands-sep"),
      cursorMovement: readRadioGroup(document, "sheet-opt-cursor-move", "logical"),
      screenshotNoHyperlink: kit.checked("sheet-opt-screenshot-hyperlink"),
      chartElementNameOnHover: kit.checked("sheet-opt-chart-name-hover"),
      chartDataValueOnHover: kit.checked("sheet-opt-chart-value-hover"),
      chartPropsNewWorkbook: kit.checked("sheet-opt-chart-props-new"),
      chartScope: kit.val("sheet-opt-chart-scope"),
      chartPropsCurrentWorkbook: kit.checked("sheet-opt-chart-props-current"),
      recentDocsShown: kit.val("sheet-opt-recent-docs"),
      quickRecentEnabled: kit.checked("sheet-opt-quick-recent"),
      quickRecentCount: kit.val("sheet-opt-quick-recent-count"),
      recentFoldersShown: kit.val("sheet-opt-recent-folders"),
      rulerUnit: kit.val("sheet-opt-ruler-unit"),
      showFormulaBar: kit.checked("sheet-opt-formula-bar"),
      disableHardwareAccel: kit.checked("sheet-opt-hardware-accel"),
      commentsMode: readRadioGroup(document, "sheet-opt-comments-mode", "all"),
      scrollBarsBetweenSheets: kit.checked("sheet-opt-scroll-bars"),
      showSheetTabs: kit.checked("sheet-opt-sheet-tabs"),
      groupDatesInAutoFilter: kit.checked("sheet-opt-group-dates"),
      objectsMode: readRadioGroup(document, "sheet-opt-objects-mode", "all"),
      showGridlines: kit.checked("sheet-opt-gridlines"),
      showRowColumnHeaders: kit.checked("sheet-opt-headings"),
      showFormulas: kit.checked("sheet-opt-show-formulas"),
      sheetRightToLeft: kit.checked("sheet-opt-sheet-rtl"),
      showPageBreaks: kit.checked("sheet-opt-page-breaks"),
      showZeros: kit.checked("sheet-opt-show-zeros"),
      outlineSymbols: kit.checked("sheet-opt-outline-symbols"),
      gridlineColor: kit.val("sheet-opt-gridline-color"),
      multiThreadCalc: kit.checked("sheet-opt-multi-thread-calc"),
      calcThreads: kit.val("sheet-opt-calc-threads"),
      ignoreDde: kit.checked("sheet-opt-ignore-dde"),
      updateLinks: kit.checked("sheet-opt-update-links"),
      a4Scale: kit.checked("sheet-opt-a4-scale"),
      use1904Date: kit.checked("sheet-opt-1904-date"),
      saveExternalLinkValues: kit.checked("sheet-opt-external-link-values"),
      lotusMenuKeys: kit.checked("sheet-opt-lotus-menu-keys"),
      lotusHelpKeys: kit.checked("sheet-opt-lotus-help-keys"),
      lotusTransitionEval: kit.checked("sheet-opt-lotus-transition-eval"),
      lotusTransitionEntry: kit.checked("sheet-opt-lotus-transition-entry"),
    };
  }

  function syncSlideAdvancedForm(document, kit, o) {
    const checkboxes = [
      ["slide-opt-select-word", "selectWordOnSelect"],
      ["slide-opt-drag-drop", "allowTextDragDrop"],
      ["slide-opt-screenshot-nohyperlink", "screenshotNoHyperlink"],
      ["slide-opt-smartart-ui", "disableSmartArtUi"],
      ["slide-opt-smart-guides", "smartGuideFeedback"],
      ["slide-opt-snap", "snapToGuides"],
      ["slide-opt-paste-format", "pasteAdjustFormat"],
      ["slide-opt-paste-options", "showPasteOptionsButton"],
      ["slide-opt-pen-select", "penSelectsContent"],
      ["slide-opt-ink-gesture", "inkGesture"],
      ["slide-opt-discard-edit", "discardEditingData"],
      ["slide-opt-no-compress", "noCompressImages"],
      ["slide-opt-adv-shortcut-keys", "a11yScreenTipShortcuts"],
      ["slide-opt-show-vertical-ruler", "showVerticalRuler"],
      ["slide-opt-hardware-accel-off", "disableHardwareAccel"],
      ["slide-opt-slideshow-hw-accel-off", "disableSlideshowHwAccel"],
      ["slide-opt-auto-extend-display", "autoExtendDisplay"],
      ["slide-opt-chart-props-new", "chartPropsAllNewPresentations"],
      ["slide-opt-chart-props-current", "chartPropsCurrentPresentation"],
      ["slide-opt-show-right-click-menu", "showRightClickMenu"],
      ["slide-opt-show-popup-toolbar", "showPopupToolbar"],
      ["slide-opt-prompt-keep-ink", "promptKeepInk"],
      ["slide-opt-end-black", "endWithBlackSlide"],
      ["slide-opt-print-while-working", "printWhileWorking"],
      ["slide-opt-print-truetype", "printTrueTypeAsGraphics"],
      ["slide-opt-print-objects", "printInsertedObjects"],
      ["slide-opt-print-high-quality", "printHighQuality"],
      ["slide-opt-print-transparent", "printTransparentGraphics"],
    ];
    for (const [id, key] of checkboxes) kit.setChecked(id, o[key]);
    kit.setVal("slide-opt-max-undo", String(o.maxUndoSteps));
    kit.setSelect("slide-opt-slide-paste", o.slidePasteOption);
    kit.setSelect("slide-opt-open-with", o.openWith);
    kit.setSelect("slide-opt-image-quality", o.imageQuality);
    kit.setSelect("slide-opt-image-resolution", o.imageResolution);
    kit.setSelect("slide-opt-chart-scope", o.chartScope);
    kit.setSelect("slide-opt-open-view", o.openView);
  }

  function readSlideAdvancedForm(document, kit) {
    return {
      selectWordOnSelect: kit.checked("slide-opt-select-word"),
      allowTextDragDrop: kit.checked("slide-opt-drag-drop"),
      screenshotNoHyperlink: kit.checked("slide-opt-screenshot-nohyperlink"),
      disableSmartArtUi: kit.checked("slide-opt-smartart-ui"),
      smartGuideFeedback: kit.checked("slide-opt-smart-guides"),
      maxUndoSteps: kit.val("slide-opt-max-undo"),
      snapToGuides: kit.checked("slide-opt-snap"),
      pasteAdjustFormat: kit.checked("slide-opt-paste-format"),
      showPasteOptionsButton: kit.checked("slide-opt-paste-options"),
      slidePasteOption: kit.val("slide-opt-slide-paste"),
      openWith: kit.val("slide-opt-open-with"),
      penSelectsContent: kit.checked("slide-opt-pen-select"),
      inkGesture: kit.checked("slide-opt-ink-gesture"),
      imageQuality: kit.val("slide-opt-image-quality"),
      imageResolution: kit.val("slide-opt-image-resolution"),
      discardEditingData: kit.checked("slide-opt-discard-edit"),
      noCompressImages: kit.checked("slide-opt-no-compress"),
      chartPropsAllNewPresentations: kit.checked("slide-opt-chart-props-new"),
      chartScope: kit.val("slide-opt-chart-scope"),
      chartPropsCurrentPresentation: kit.checked("slide-opt-chart-props-current"),
      showVerticalRuler: kit.checked("slide-opt-show-vertical-ruler"),
      disableHardwareAccel: kit.checked("slide-opt-hardware-accel-off"),
      disableSlideshowHwAccel: kit.checked("slide-opt-slideshow-hw-accel-off"),
      autoExtendDisplay: kit.checked("slide-opt-auto-extend-display"),
      openView: kit.val("slide-opt-open-view"),
      showRightClickMenu: kit.checked("slide-opt-show-right-click-menu"),
      showPopupToolbar: kit.checked("slide-opt-show-popup-toolbar"),
      promptKeepInk: kit.checked("slide-opt-prompt-keep-ink"),
      endWithBlackSlide: kit.checked("slide-opt-end-black"),
      printWhileWorking: kit.checked("slide-opt-print-while-working"),
      printTrueTypeAsGraphics: kit.checked("slide-opt-print-truetype"),
      printInsertedObjects: kit.checked("slide-opt-print-objects"),
      printHighQuality: kit.checked("slide-opt-print-high-quality"),
      printTransparentGraphics: kit.checked("slide-opt-print-transparent"),
    };
  }

  function syncAutoCorrectCheckboxes(doc, module, o) {
    const m = module === "SLIDE" ? "slide" : "sheet";
    const set = (slug, field) => {
      const cb = doc.getElementById(`${m}-opt-ac-${slug}`);
      if (cb) cb.checked = o[field] !== false;
    };
    set("show-button", "autoCorrectShowOptionsButton");
    set("two-caps", "autoCorrectTwoCaps");
    set("cap", "autoCorrectCap");
    set("weekdays", "autoCorrectWeekdays");
    set("capslock", "autoCorrectCapsLock");
    set("list", "autoCorrectReplaceList");
    const ke = doc.getElementById(`${m}-opt-ac-korean-english`);
    if (ke) ke.checked = o.autoCorrectKoreanEnglish === true;
    set("hyperlinks", "autoFormatHyperlinks");
    set("table-rows", "autoFormatTableRows");
    set("calc-columns", "autoFormatCalcColumns");
  }

  function syncProofingForm(doc, module, o) {
    const ids = PROOF_DOM[module === "SLIDE" ? "SLIDE" : "SHEET"];
    const set = (id, checked) => {
      const cb = doc.getElementById(id);
      if (cb) cb.checked = checked !== false;
    };
    set(ids.ignoreUppercase, o.proofIgnoreUppercase);
    set(ids.ignoreNumbers, o.proofIgnoreNumbers);
    set(ids.ignoreAddresses, o.proofIgnoreAddresses);
    set(ids.flagRepeated, o.proofFlagRepeated);
    const mainWord = doc.getElementById(ids.mainWordListOnly);
    if (mainWord) mainWord.checked = o.proofMainWordListOnly === true;
    if (ids.language) {
      const lang = doc.getElementById(ids.language);
      if (lang) {
        lang.value = PROOF_LANGUAGES.has(o.proofLanguage) ? o.proofLanguage : "ko-KR";
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(lang);
      }
    }
    if (module === "SLIDE") {
      const typing = doc.getElementById(ids.checkTyping);
      if (typing) typing.checked = o.proofCheckTyping === true;
      const hide = doc.getElementById(ids.hideErrors);
      if (hide) hide.checked = o.proofHideErrors !== false;
      const confused = doc.getElementById(ids.confusedWords);
      if (confused) confused.checked = o.proofConfusedWords === true;
      const grammar = doc.getElementById(ids.markGrammar);
      if (grammar) grammar.checked = o.proofMarkGrammar === true;
      syncSlideProofDependents(doc);
    }
    syncAutoCorrectCheckboxes(doc, module, o);
  }

  function readProofingForm(doc, module) {
    const ids = PROOF_DOM[module === "SLIDE" ? "SLIDE" : "SHEET"];
    const get = (id) => Boolean(doc.getElementById(id)?.checked);
    const out = {
      proofIgnoreUppercase: get(ids.ignoreUppercase),
      proofIgnoreNumbers: get(ids.ignoreNumbers),
      proofIgnoreAddresses: get(ids.ignoreAddresses),
      proofFlagRepeated: get(ids.flagRepeated),
      proofMainWordListOnly: get(ids.mainWordListOnly),
    };
    if (ids.language) out.proofLanguage = doc.getElementById(ids.language)?.value;
    if (module === "SLIDE") {
      out.proofCheckTyping = get(ids.checkTyping);
      out.proofHideErrors = get(ids.hideErrors);
      out.proofConfusedWords = get(ids.confusedWords);
      out.proofMarkGrammar = get(ids.markGrammar);
    }
    return out;
  }

  function createProofingController(doc, kit, module, initialOptions) {
    const m = module === "SLIDE" ? "slide" : "sheet";
    const acId = (slug) => `${m}-opt-ac-${slug}`;
    const dialogId = `${m}-opt-autocorrect-dialog`;
    const clonePairs = (list) =>
      (Array.isArray(list) ? list : DEFAULT_REPLACEMENTS).map((pair) => ({ from: pair.from, to: pair.to }));
    let draft = {};
    let draftReplacements = [];
    let selectedReplacement = 0;
    let acDialog = null;
    let acSnapshot = null;
    let acOkPressed = false;

    const pickFlag = (options, field) =>
      typeof options?.[field] === "boolean" ? options[field] : Boolean(AUTO_CORRECT_DEFAULTS[field]);

    const el = (tag, attrs = {}, ...children) => {
      const node = doc.createElement(tag);
      for (const [key, value] of Object.entries(attrs || {})) {
        if (key === "text") node.textContent = value;
        else if (key === "value") node.value = String(value);
        else if (key === "checked") node.checked = Boolean(value);
        else if (key === "disabled") node.disabled = Boolean(value);
        else if (key === "type") node.type = value;
        else if (value === true) node.setAttribute(key, "");
        else if (value !== false && value != null) node.setAttribute(key, String(value));
      }
      const add = (child) => {
        if (child == null || child === false) return;
        if (Array.isArray(child)) child.forEach(add);
        else if (typeof child === "string") node.appendChild(doc.createTextNode(child));
        else node.appendChild(child);
      };
      children.forEach(add);
      return node;
    };

    const acCheck = (slug, label, field) =>
      el("div", { class: "dialog-row" },
        el("label", { class: "dialog-checkbox" },
          el("input", { id: acId(slug), type: "checkbox", checked: draft[field] !== false }),
          el("span", { text: label })));

    const renderReplacementList = () => {
      const list = doc.getElementById(`${m}-opt-ac-replace-list`);
      if (!list) return;
      list.replaceChildren();
      draftReplacements.forEach((pair, index) => {
        const row = el("div", {
          class: `${m}-opt-ac-replace-item` + (index === selectedReplacement ? " active" : ""),
          role: "option",
          "aria-selected": index === selectedReplacement ? "true" : "false",
          text: pair.from + "  →  " + pair.to,
        });
        row.addEventListener("click", () => {
          selectedReplacement = index;
          renderReplacementList();
        });
        list.appendChild(row);
      });
      const removeBtn = doc.getElementById(`btn-${m}-opt-ac-remove`);
      if (removeBtn) removeBtn.disabled = draftReplacements.length === 0;
    };

    const syncDialogFromDraft = () => {
      if (!acDialog) return;
      for (const [slug, field] of AC_FIELDS) {
        const cb = doc.getElementById(acId(slug));
        if (cb) cb.checked = draft[field] !== false;
      }
      renderReplacementList();
    };

    const snapshotAc = () => ({
      flags: Object.fromEntries(AC_FIELDS.map(([, field]) => [field, Boolean(draft[field])])),
      replacements: clonePairs(draftReplacements),
    });

    const restoreAc = () => {
      if (!acSnapshot) return;
      draft = { ...draft, ...acSnapshot.flags };
      draftReplacements = clonePairs(acSnapshot.replacements);
      selectedReplacement = 0;
      syncDialogFromDraft();
    };

    const ensureAutoCorrectDialog = () => {
      if (acDialog) return acDialog;
      const existing = doc.getElementById(dialogId);
      if (existing) {
        acDialog = existing;
        return acDialog;
      }
      const dlg = el("dialog", { id: dialogId, class: "tool-dialog", "aria-labelledby": `${m}-opt-ac-title` });
      const wrap = el("div", { class: "dialog-wrap" });
      const title = el("div", { class: "dialog-title" },
        el("span", { id: `${m}-opt-ac-title`, text: "자동 고침" }),
        el("button", { type: "button", class: "dialog-close", "data-dialog-close": true, "aria-label": "닫기", text: "×" }));
      const tabBar = el("div", { class: "dialog-tabs", role: "tablist", "aria-label": "자동 고침" },
        el("button", { type: "button", class: "dialog-tab active", role: "tab", "aria-selected": "true", "data-ac-tab": "autocorrect", text: "자동 고침" }),
        el("button", { type: "button", class: "dialog-tab", role: "tab", "aria-selected": "false", "data-ac-tab": "autoformat", text: "입력할 때 자동 서식" }));
      const quickTab = el("div", { class: "dialog-body", role: "tabpanel", "aria-label": "자동 고침", "data-ac-panel": "autocorrect" },
        acCheck("show-button", "자동 고침 옵션 단추 표시(H)", "autoCorrectShowOptionsButton"),
        el("div", { class: `dialog-row ${m}-opt-ac-inline-row` },
          el("label", { class: "dialog-checkbox" },
            el("input", { id: acId("two-caps"), type: "checkbox", checked: draft.autoCorrectTwoCaps !== false }),
            el("span", { text: "처음 두 문자가 대문자인 경우 고침[THhe → The](O)" })),
          el("button", { type: "button", id: `btn-${m}-opt-ac-exceptions`, class: "dialog-btn", "data-button-width": "lg", disabled: true, text: "예외 항목(E)…" })),
        acCheck("cap", "문장의 첫 글자를 대문자로[the → The](S)", "autoCorrectCap"),
        el("div", { class: `dialog-row ${m}-opt-ac-inline-row` },
          el("label", { class: "dialog-checkbox" },
            el("input", { id: acId("weekdays"), type: "checkbox", checked: draft.autoCorrectWeekdays !== false }),
            el("span", { text: "요일을 대문자로[monday → Monday](N)" })),
          el("label", { class: "dialog-checkbox" },
            el("input", { id: acId("korean-english"), type: "checkbox", checked: draft.autoCorrectKoreanEnglish === true }),
            el("span", { text: "한/영 자동 고침(K)" }))),
        acCheck("capslock", "<Caps Lock> 키 사용 오류 고침[THE → The](L)", "autoCorrectCapsLock"),
        acCheck("list", "다음 목록에 있는 내용대로 자동으로 바꾸기(T)", "autoCorrectReplaceList"),
        el("div", { class: "dialog-row" },
          el("label", { class: "dialog-label", for: acId("replace-from"), text: "입력(R):" }),
          el("input", { id: acId("replace-from"), class: "dialog-input", type: "text", maxlength: "32", autocomplete: "off" })),
        el("div", { class: "dialog-row" },
          el("label", { class: "dialog-label", for: acId("replace-to"), text: "결과(W):" }),
          el("input", { id: acId("replace-to"), class: "dialog-input", type: "text", maxlength: "32", autocomplete: "off" })),
        el("div", { id: `${m}-opt-ac-replace-list`, class: "dialog-list", role: "listbox", "aria-label": "자동 고침 목록", tabindex: "0" }),
        el("div", { class: "dialog-row" },
          el("button", { type: "button", id: `btn-${m}-opt-ac-add`, class: "dialog-btn", "data-button-width": "md", text: "추가(A)" }),
          el("button", { type: "button", id: `btn-${m}-opt-ac-remove`, class: "dialog-btn", "data-button-width": "md", text: "삭제(D)" })));
      const formatTab = el("div", { class: "dialog-body", role: "tabpanel", "aria-label": "입력할 때 자동 서식", "data-ac-panel": "autoformat", hidden: true },
        el("fieldset", { class: "dialog-group" },
          el("legend", { text: "입력할 때 자동으로 바꾸기" }),
          acCheck("hyperlinks", "인터넷과 네트워크 경로를 하이퍼링크로 설정", "autoFormatHyperlinks")),
        el("fieldset", { class: "dialog-group" },
          el("legend", { text: "작업할 때 적용" }),
          acCheck("table-rows", "표에 행 및 열 포함", "autoFormatTableRows")),
        el("fieldset", { class: "dialog-group" },
          el("legend", { text: "작업할 때 자동으로 서식 설정" }),
          acCheck("calc-columns", "표에 수식을 채워 계산된 열 만들기", "autoFormatCalcColumns")));
      const footer = el("div", { class: "dialog-footer" },
        el("button", { type: "button", class: "dialog-btn", "data-dialog-close": true, "data-button-width": "sm", text: "취소" }),
        el("button", { type: "button", id: `btn-${m}-opt-ac-ok`, class: "dialog-btn dialog-btn-primary", "data-button-width": "sm", text: "확인" }));
      for (const child of [title, tabBar, quickTab, formatTab, footer]) wrap.appendChild(child);
      dlg.appendChild(wrap);
      doc.body.appendChild(dlg);

      const acTabs = Array.from(dlg.querySelectorAll("[data-ac-tab]"));
      const acPanels = Array.from(dlg.querySelectorAll("[data-ac-panel]"));
      const activateAcTab = (name) => {
        for (const tab of acTabs) {
          const on = tab.dataset.acTab === name;
          tab.classList.toggle("active", on);
          tab.setAttribute("aria-selected", on ? "true" : "false");
        }
        for (const panel of acPanels) panel.hidden = panel.dataset.acPanel !== name;
      };
      for (const tab of acTabs) tab.addEventListener("click", () => activateAcTab(tab.dataset.acTab || "autocorrect"));

      const closeAc = (ok) => {
        acOkPressed = ok;
        if (ok) {
          for (const [slug, field] of AC_FIELDS) {
            const cb = doc.getElementById(acId(slug));
            if (cb) draft[field] = Boolean(cb.checked);
          }
        } else {
          restoreAc();
        }
        kit.closeDialog(dialogId);
      };
      for (const closer of dlg.querySelectorAll("[data-dialog-close]")) closer.addEventListener("click", () => closeAc(false));
      doc.getElementById(`btn-${m}-opt-ac-ok`)?.addEventListener("click", () => closeAc(true));
      dlg.addEventListener("cancel", (ev) => {
        ev.preventDefault();
        closeAc(false);
      });
      dlg.addEventListener("close", () => {
        if (!acOkPressed) restoreAc();
        acOkPressed = false;
      });
      doc.getElementById(`btn-${m}-opt-ac-add`)?.addEventListener("click", () => {
        const from = cleanText(doc.getElementById(acId("replace-from"))?.value || "", 32);
        const toRaw = String(doc.getElementById(acId("replace-to"))?.value || "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
        if (!from || !toRaw || [...toRaw].length > 32 || draftReplacements.some((pair) => pair.from === from)) return;
        draftReplacements.push({ from, to: toRaw });
        selectedReplacement = draftReplacements.length - 1;
        renderReplacementList();
      });
      doc.getElementById(`btn-${m}-opt-ac-remove`)?.addEventListener("click", () => {
        if (selectedReplacement < 0 || selectedReplacement >= draftReplacements.length) return;
        draftReplacements.splice(selectedReplacement, 1);
        selectedReplacement = Math.max(0, Math.min(selectedReplacement, draftReplacements.length - 1));
        renderReplacementList();
      });
      acDialog = dlg;
      return acDialog;
    };

    const load = (options = initialOptions) => {
      const src = options || {};
      draft = Object.fromEntries(AC_FIELDS.map(([, field]) => [field, pickFlag(src, field)]));
      draftReplacements = clonePairs(Array.isArray(src.autoCorrectReplacements) ? src.autoCorrectReplacements : DEFAULT_REPLACEMENTS);
      selectedReplacement = 0;
      syncDialogFromDraft();
    };

    const readMainDomFlags = () => {
      for (const [slug, field] of AC_FIELDS) {
        const cb = doc.getElementById(acId(slug));
        if (cb) draft[field] = Boolean(cb.checked);
      }
    };

    const writeMainDomFlags = () => {
      for (const [slug, field] of AC_FIELDS) {
        const cb = doc.getElementById(acId(slug));
        if (cb) cb.checked = draft[field] !== false;
      }
    };

    const openAutoCorrect = () => {
      ensureAutoCorrectDialog();
      readMainDomFlags();
      acSnapshot = snapshotAc();
      acOkPressed = false;
      syncDialogFromDraft();
      const tabs = Array.from(acDialog.querySelectorAll("[data-ac-tab]"));
      const panels = Array.from(acDialog.querySelectorAll("[data-ac-panel]"));
      for (const tab of tabs) {
        const on = tab.dataset.acTab === "autocorrect";
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
      }
      for (const panel of panels) panel.hidden = panel.dataset.acPanel !== "autocorrect";
      const onAcClose = () => {
        acDialog?.removeEventListener("close", onAcClose);
        writeMainDomFlags();
      };
      acDialog.addEventListener("close", onAcClose);
      kit.openDialog(dialogId);
    };

    const getState = () => {
      const out = {};
      for (const [slug, field] of AC_FIELDS) {
        const cb = doc.getElementById(acId(slug));
        out[field] = cb ? Boolean(cb.checked) : Boolean(draft[field]);
      }
      out.autoCorrectReplacements = clonePairs(draftReplacements);
      return out;
    };

    load(initialOptions);
    return { load, openAutoCorrect, getState, syncDialogFromDraft };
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

  function normalizePivotLayoutOptions(src = {}) {
    const raw = src && typeof src === "object" ? src : {};
    return {
      pivotDefaultSubtotals: PIVOT_LAYOUT_SUBTOTALS.has(raw.pivotDefaultSubtotals)
        ? raw.pivotDefaultSubtotals
        : PIVOT_LAYOUT_DEFAULTS.pivotDefaultSubtotals,
      pivotDefaultIncludeFiltered: raw.pivotDefaultIncludeFiltered === true,
      pivotDefaultGrandTotals: PIVOT_LAYOUT_GRAND_TOTALS.has(raw.pivotDefaultGrandTotals)
        ? raw.pivotDefaultGrandTotals
        : PIVOT_LAYOUT_DEFAULTS.pivotDefaultGrandTotals,
      pivotDefaultReportLayout: PIVOT_LAYOUT_REPORTS.has(raw.pivotDefaultReportLayout)
        ? raw.pivotDefaultReportLayout
        : PIVOT_LAYOUT_DEFAULTS.pivotDefaultReportLayout,
      pivotDefaultRepeatLabels: raw.pivotDefaultRepeatLabels === true,
      pivotDefaultBlankRows: raw.pivotDefaultBlankRows === true,
    };
  }

  function createLayoutController(doc, kit) {
    const dialogId = "sheet-opt-default-layout-dialog";
    const ids = Object.freeze({
      importRange: "sheet-opt-layout-import-range",
      importRef: "btn-sheet-opt-layout-import-ref",
      importBtn: "btn-sheet-opt-layout-import",
      subtotals: "sheet-opt-layout-subtotals",
      includeFiltered: "sheet-opt-layout-include-filtered",
      grandTotals: "sheet-opt-layout-grand-totals",
      reportLayout: "sheet-opt-layout-report-layout",
      repeatLabels: "sheet-opt-layout-repeat-labels",
      blankRows: "sheet-opt-layout-blank-rows",
      applyTarget: "sheet-opt-layout-apply-target",
      applyBtn: "btn-sheet-opt-layout-apply",
      reset: "btn-sheet-opt-layout-reset",
      ok: "btn-sheet-opt-layout-ok",
      status: "sheet-opt-layout-status",
    });
    let saved = { ...PIVOT_LAYOUT_DEFAULTS };
    let draft = { ...saved };
    let statusText = "";
    let bound = false;
    let okPressed = false;

    const setStatus = (text) => {
      statusText = text;
      const node = doc.getElementById(ids.status);
      if (node) node.textContent = text;
    };

    const selectionRef = () => {
      const range = runtime.getSheetController?.()?.getSelectionRange?.();
      const rules = host.__CONSORSOFFICE_SHEET_RULES__;
      if (!range || typeof rules?.formatRanges !== "function") return "A1";
      const r1 = Math.min(range.r1, range.r2);
      const r2 = Math.max(range.r1, range.r2);
      const c1 = Math.min(range.c1, range.c2);
      const c2 = Math.max(range.c1, range.c2);
      if (![r1, r2, c1, c2].every((n) => Number.isInteger(n) && n >= 1)) return "A1";
      return rules.formatRanges([{ row0: r1 - 1, col0: c1 - 1, row1: r2 - 1, col1: c2 - 1 }]) || "A1";
    };

    const textOf = (id) => String(doc.getElementById(id)?.value ?? "");
    const checkedOf = (id) => Boolean(doc.getElementById(id)?.checked);
    const readDom = () => normalizePivotLayoutOptions({
      pivotDefaultSubtotals: textOf(ids.subtotals),
      pivotDefaultIncludeFiltered: checkedOf(ids.includeFiltered),
      pivotDefaultGrandTotals: textOf(ids.grandTotals),
      pivotDefaultReportLayout: textOf(ids.reportLayout),
      pivotDefaultRepeatLabels: checkedOf(ids.repeatLabels),
      pivotDefaultBlankRows: checkedOf(ids.blankRows),
    });

    const layoutFromDraft = (opts) => ({
      subtotals: opts.pivotDefaultSubtotals,
      includeFiltered: opts.pivotDefaultIncludeFiltered,
      grandTotals: opts.pivotDefaultGrandTotals,
      reportLayout: opts.pivotDefaultReportLayout,
      repeatLabels: opts.pivotDefaultRepeatLabels,
      blankRows: opts.pivotDefaultBlankRows,
    });

    const allPivotEntries = () => {
      const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
      const sheets = Object.keys(layout?.getAll?.() || {});
      const active = runtime.getActiveSheetName?.() || "";
      if (active && !sheets.includes(active)) sheets.unshift(active);
      const out = [];
      for (const sheet of sheets) {
        for (const pivot of layout?.pivotsOf?.(sheet) || []) {
          const name = String(pivot?.name || "");
          if (name) out.push({ sheet, name });
        }
      }
      return out;
    };

    const fillApplyTargets = () => {
      const sel = doc.getElementById(ids.applyTarget);
      if (!sel) return;
      const entries = allPivotEntries();
      const prev = sel.value;
      sel.replaceChildren();
      if (entries.length === 0) {
        const none = doc.createElement("option");
        none.value = "";
        none.textContent = "(피벗 테이블 없음)";
        sel.appendChild(none);
        sel.value = "";
      } else {
        for (const entry of entries) {
          const opt = doc.createElement("option");
          opt.value = JSON.stringify([entry.sheet, entry.name]);
          opt.textContent = entry.name + " (" + entry.sheet + ")";
          sel.appendChild(opt);
        }
        const all = doc.createElement("option");
        all.value = "*";
        all.textContent = "모든 피벗 테이블";
        sel.appendChild(all);
        const values = [...sel.querySelectorAll("option")].map((option) => option.value);
        sel.value = values.includes(prev) ? prev : JSON.stringify([entries[0].sheet, entries[0].name]);
      }
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
    };

    const applyLayoutToPivot = async () => {
      const raw = String(doc.getElementById(ids.applyTarget)?.value || "");
      const entries = allPivotEntries();
      if (!raw || entries.length === 0) {
        setStatus("적용할 피벗 테이블이 없습니다.");
        return;
      }
      const current = readDom();
      draft = current;
      if (raw === "*") {
        const targets = entries.map((entry) => ({ sheet: entry.sheet, name: entry.name }));
        const ok = await host.__CONSORSOFFICE_SHEET_PIVOT__?.updatePivotOptionsMany?.(
          targets,
          { layout: layoutFromDraft(current) },
          "기본 레이아웃 적용"
        );
        setStatus(ok ? "모든 피벗 테이블에 레이아웃을 적용했습니다." : "레이아웃을 적용하지 못했습니다.");
        return;
      }
      let target = null;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) target = { sheet: String(parsed[0] || ""), name: String(parsed[1] || "") };
      } catch {
        target = null;
      }
      if (!target || !entries.some((entry) => entry.sheet === target.sheet && entry.name === target.name)) {
        setStatus("적용할 피벗 테이블이 없습니다.");
        return;
      }
      const ok = await host.__CONSORSOFFICE_SHEET_PIVOT__?.updatePivotOptions?.(
        target.sheet,
        target.name,
        { layout: layoutFromDraft(current) },
        "기본 레이아웃 적용"
      );
      setStatus(ok ? "피벗 테이블 '" + target.name + "'에 레이아웃을 적용했습니다." : "레이아웃을 적용하지 못했습니다.");
    };

    const syncDom = () => {
      const setSelect = (id, value) => {
        const sel = doc.getElementById(id);
        if (!sel) return;
        sel.value = value;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
      };
      setSelect(ids.subtotals, draft.pivotDefaultSubtotals);
      setSelect(ids.grandTotals, draft.pivotDefaultGrandTotals);
      setSelect(ids.reportLayout, draft.pivotDefaultReportLayout);
      const setChecked = (id, value) => {
        const cb = doc.getElementById(id);
        if (cb) cb.checked = Boolean(value);
      };
      setChecked(ids.includeFiltered, draft.pivotDefaultIncludeFiltered);
      setChecked(ids.repeatLabels, draft.pivotDefaultRepeatLabels);
      setChecked(ids.blankRows, draft.pivotDefaultBlankRows);
      const status = doc.getElementById(ids.status);
      if (status) status.textContent = statusText;
    };

    const colIndex = (letters) => {
      let n = 0;
      for (const ch of String(letters || "").toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
      return n - 1;
    };

    const findPivotAt = (ref, sheet) => {
      const model = host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;
      const box = model?.parseSingleBox0?.(ref);
      if (!box) return null;
      const pivots = host.__CONSORSOFFICE_SHEET_LAYOUT__?.pivotsOf?.(sheet) || [];
      return pivots.find((p) => {
        const pb = model?.parseSingleBox0?.(p?.location);
        return Boolean(pb) && box.row0 >= pb.row0 && box.row0 <= pb.row1 && box.col0 >= pb.col0 && box.col0 <= pb.col1;
      }) || null;
    };

    const importLayout = () => {
      const raw = textOf(ids.importRange).trim();
      const first = raw.split(":")[0].replace(/[$]/g, "").toUpperCase();
      const match = /^([A-Z]+)([0-9]+)$/.exec(first);
      if (!match) {
        setStatus("가져올 셀 참조가 올바르지 않습니다.");
        return;
      }
      const cellRow = Number(match[2]) - 1;
      const cellCol = colIndex(match[1]);
      const sheet = runtime.getActiveSheetName?.() || "";
      const pivots = host.__CONSORSOFFICE_SHEET_LAYOUT__?.pivotsOf?.(sheet) || [];
      const model = host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;
      const pivot = pivots.find((p) => {
        const box = model?.parseSingleBox0?.(p?.location);
        return Boolean(box) && cellRow >= box.row0 && cellRow <= box.row1 && cellCol >= box.col0 && cellCol <= box.col1;
      });
      if (!pivot) {
        setStatus("선택한 셀에 피벗 테이블이 없습니다.");
        return;
      }
      const layout = model?.normalizePivotLayout?.(pivot.layout) || model?.PIVOT_LAYOUT_DEFAULTS || {
        subtotals: "top",
        includeFiltered: false,
        grandTotals: "rowsAndColumns",
        reportLayout: "compact",
        repeatLabels: false,
        blankRows: false,
      };
      draft = normalizePivotLayoutOptions({
        pivotDefaultSubtotals: layout.subtotals,
        pivotDefaultIncludeFiltered: layout.includeFiltered,
        pivotDefaultGrandTotals: layout.grandTotals,
        pivotDefaultReportLayout: layout.reportLayout,
        pivotDefaultRepeatLabels: layout.repeatLabels,
        pivotDefaultBlankRows: layout.blankRows,
      });
      syncDom();
      setStatus("피벗 테이블 '" + String(pivot.name || "") + "'의 레이아웃을 가져왔습니다.");
    };

    const bind = () => {
      if (bound) return;
      const dlg = doc.getElementById(dialogId);
      if (!dlg || !doc.getElementById(ids.ok)) return;
      bound = true;
      dlg.addEventListener("close", () => {
        if (!okPressed) draft = { ...saved };
        okPressed = false;
        setStatus("");
      });
      doc.getElementById(ids.ok)?.addEventListener("click", () => {
        saved = readDom();
        draft = { ...saved };
        okPressed = true;
        setStatus("");
        kit?.closeDialog?.(dialogId);
      });
      doc.getElementById(ids.importRef)?.addEventListener("click", () => {
        kit?.setVal?.(ids.importRange, selectionRef());
        setStatus("");
      });
      doc.getElementById(ids.importBtn)?.addEventListener("click", () => importLayout());
      doc.getElementById("btn-sheet-opt-layout-pivot-options")?.addEventListener("click", () => {
        const sheet = runtime.getActiveSheetName?.() || "";
        const pivots = host.__CONSORSOFFICE_SHEET_LAYOUT__?.pivotsOf?.(sheet) || [];
        const pivot = findPivotAt(selectionRef(), sheet) || pivots[0] || null;
        if (!pivot) {
          setStatus("선택한 셀에 피벗 테이블이 없습니다.");
          return;
        }
        setStatus("");
        host.__CONSORSOFFICE_SHEET_PIVOT__?.openPivotOptionsDialog?.(pivot);
      });
      doc.getElementById(ids.applyBtn)?.addEventListener("click", () => void applyLayoutToPivot());
      doc.getElementById(ids.reset)?.addEventListener("click", () => {
        draft = { ...PIVOT_LAYOUT_DEFAULTS };
        syncDom();
        setStatus("기본값으로 다시 설정했습니다.");
      });
    };

    const load = (options = PIVOT_LAYOUT_DEFAULTS) => {
      saved = normalizePivotLayoutOptions(options);
      draft = { ...saved };
    };

    const open = () => {
      draft = { ...saved };
      setStatus("");
      okPressed = false;
      kit?.openDialog?.(dialogId);
      bind();
      kit?.setVal?.(ids.importRange, selectionRef());
      fillApplyTargets();
      syncDom();
      doc.getElementById(ids.importRange)?.focus?.();
    };

    const getState = () => ({ ...saved });
    load(PIVOT_LAYOUT_DEFAULTS);
    return { load, open, getState };
  }

  function createCustomListsController(doc, kit) {
    const dialogId = "sheet-custom-lists-dialog";
    const ids = Object.freeze({
      list: "sheet-custom-lists-list",
      items: "sheet-custom-lists-items",
      add: "btn-sheet-custom-lists-add",
      remove: "btn-sheet-custom-lists-delete",
      ok: "btn-sheet-custom-lists-ok",
      status: "sheet-custom-lists-status",
    });
    let bound = false;
    let scope = "workbook";
    let draft = [];
    // Session-scoped draft for the SHEET options dialog: confirms stay here only while that dialog
    // is open, persist on its confirm, and are discarded on its cancel/close and on app restart.
    let pendingGlobalLists = null;
    let selected = { type: "builtin", index: 0 };
    let statusText = "";

    const builtinLists = () =>
      (host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__?.builtinCustomLists?.() || []).map((list) => [...list]);

    const listEntries = () => [
      ...builtinLists().map((items, index) => ({ type: "builtin", index, items })),
      ...draft.map((items, index) => ({ type: "user", index, items })),
    ];

    const entryAt = (type, index) => {
      if (type === "builtin") return builtinLists()[index] || null;
      return draft[index] || null;
    };

    const sameSelection = (entry) => entry.type === selected.type && entry.index === selected.index;

    const selectedEntry = () => {
      const items = entryAt(selected.type, selected.index);
      return items ? { type: selected.type, index: selected.index, items } : null;
    };

    const parseEditorItems = (text) => {
      const items = [];
      const seen = new Set();
      for (const rawLine of String(text ?? "").split(/\r?\n/)) {
        const line = rawLine.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
        if (!line) continue;
        const key = line.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(line);
      }
      return items;
    };

    const setStatus = (text) => {
      statusText = text;
      const node = doc.getElementById(ids.status);
      if (node) node.textContent = text;
    };

    const syncEditorToDraft = () => {
      if (selected.type !== "user") return;
      const index = selected.index;
      if (index < 0 || index >= draft.length) return;
      const editor = doc.getElementById(ids.items);
      draft[index] = parseEditorItems(editor?.value || "");
    };

    const renderList = () => {
      const list = doc.getElementById(ids.list);
      if (!list) return;
      list.replaceChildren();
      for (const entry of listEntries()) {
        const row = doc.createElement("div");
        const on = sameSelection(entry);
        row.className = "sheet-custom-row" + (on ? " active" : "");
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", on ? "true" : "false");
        row.textContent = entry.items.length ? entry.items.join(", ") : "새 목록";
        row.title = row.textContent;
        if (on) row.id = "sheet-custom-lists-selected";
        row.addEventListener("click", () => selectEntry(entry.type, entry.index));
        list.appendChild(row);
      }
      list.setAttribute("aria-activedescendant", "sheet-custom-lists-selected");
      list.querySelector?.(".sheet-custom-row.active")?.scrollIntoView?.({ block: "nearest" });
    };

    const renderEditor = () => {
      const editor = doc.getElementById(ids.items);
      if (!editor) return;
      const entry = selectedEntry();
      editor.value = entry ? entry.items.join("\n") : "";
      editor.readOnly = !entry || entry.type === "builtin";
    };

    const renderButtons = () => {
      const removeBtn = doc.getElementById(ids.remove);
      if (removeBtn) removeBtn.disabled = selected.type !== "user";
    };

    const renderAll = () => {
      renderList();
      renderEditor();
      renderButtons();
      setStatus(statusText);
    };

    const selectEntry = (type, index) => {
      syncEditorToDraft();
      selected = { type, index };
      statusText = "";
      renderAll();
    };

    const addList = () => {
      if (draft.length >= CUSTOM_LISTS_LIMITS.lists) {
        setStatus("사용자 지정 목록은 " + CUSTOM_LISTS_LIMITS.lists + "개까지 추가할 수 있습니다.");
        return;
      }
      syncEditorToDraft();
      draft.push([]);
      selected = { type: "user", index: draft.length - 1 };
      statusText = "";
      renderAll();
      doc.getElementById(ids.items)?.focus?.();
    };

    const removeList = () => {
      if (selected.type !== "user") return;
      syncEditorToDraft();
      const index = selected.index;
      if (index < 0 || index >= draft.length) return;
      draft.splice(index, 1);
      if (draft.length > 0) {
        selected = { type: "user", index: Math.min(index, draft.length - 1) };
      } else {
        selected = { type: "builtin", index: 0 };
      }
      statusText = "";
      renderAll();
    };

    const commit = () => {
      syncEditorToDraft();
      for (const items of draft) {
        if (items.length > CUSTOM_LISTS_LIMITS.items) {
          setStatus("목록 항목은 " + CUSTOM_LISTS_LIMITS.items + "개까지 입력할 수 있습니다.");
          return;
        }
        if (items.some((item) => [...item].length > CUSTOM_LISTS_LIMITS.itemChars)) {
          setStatus("목록 항목은 " + CUSTOM_LISTS_LIMITS.itemChars + "자까지 입력할 수 있습니다.");
          return;
        }
      }
      const lists = draft.filter((items) => items.length > 0);
      if (scope === "global") {
        // The global list stays pending until the parent SHEET options dialog is confirmed.
        pendingGlobalLists = lists.map((list) => [...list]);
        kit.closeDialog(dialogId);
        return;
      }
      const saved = saveWorkbookCustomLists(lists, doc);
      if (!saved) {
        setStatus("사용자 지정 목록을 저장하지 못했습니다.");
        return;
      }
      kit.closeDialog(dialogId);
    };

    const loadDraft = () => {
      const source =
        scope === "global"
          ? pendingGlobalLists ?? getSheetOptions().customLists
          : workbookCustomLists.length > 0
            ? workbookCustomLists
            : getSheetOptions().customLists;
      draft = source.map((list) => [...list]);
      selected = { type: "builtin", index: 0 };
      statusText = "";
    };

    const bind = () => {
      if (bound) return;
      const dlg = doc.getElementById(dialogId);
      if (!dlg) return;
      bound = true;
      doc.getElementById(ids.add)?.addEventListener("click", addList);
      doc.getElementById(ids.remove)?.addEventListener("click", removeList);
      doc.getElementById(ids.ok)?.addEventListener("click", commit);
      doc.getElementById(ids.items)?.addEventListener("input", () => {
        syncEditorToDraft();
        renderList();
      });
      doc.getElementById(ids.list)?.addEventListener("keydown", (ev) => {
        const entries = listEntries();
        if (entries.length === 0) return;
        const current = entries.findIndex((entry) => sameSelection(entry));
        let next = current;
        if (ev.key === "ArrowDown") next = (current + 1) % entries.length;
        else if (ev.key === "ArrowUp") next = (current - 1 + entries.length) % entries.length;
        else if (ev.key === "Home") next = 0;
        else if (ev.key === "End") next = entries.length - 1;
        else return;
        ev.preventDefault?.();
        const entry = entries[next];
        selectEntry(entry.type, entry.index);
      });
      dlg.addEventListener("close", () => {
        statusText = "";
      });
    };

    const open = (nextScope) => {
      scope = nextScope === "global" ? "global" : "workbook";
      const dlg = kit.openDialog(dialogId);
      if (!dlg) return false;
      bind();
      loadDraft();
      renderAll();
      doc.getElementById(ids.list)?.focus?.();
      return true;
    };

    const getPendingGlobalLists = () =>
      pendingGlobalLists === null ? null : pendingGlobalLists.map((list) => [...list]);
    const resetGlobalPending = () => {
      pendingGlobalLists = null;
    };

    return { open, getPendingGlobalLists, resetGlobalPending };
  }

  let sheetCustomListsController = null;

  function hydrateWorkbookCustomLists(raw) {
    workbookCustomLists = cleanCustomLists(raw);
    return workbookCustomLists.map((list) => [...list]);
  }

  function sheetWorkbookCustomLists() {
    return workbookCustomLists.map((list) => [...list]);
  }

  function workbookCustomListsField() {
    return workbookCustomLists.length > 0 ? { customLists: sheetWorkbookCustomLists() } : {};
  }

  // Pivot options confirm updates only the current workbook list; the global settings list stays
  // untouched. Priority stays workbook → global → built-in in the pivot model.
  function saveWorkbookCustomLists(lists, document = host.document) {
    const clean = cleanCustomLists(lists);
    workbookCustomLists = clean.map((list) => [...list]);
    emitChange(document);
    return workbookCustomLists.map((list) => [...list]);
  }

  // The SHEET options screen confirm is the only path that persists the global settings list in
  // `consorsoffice.sheet-options`; the nested list dialog only stages a pending draft until then.
  // Workbook lists are never changed here.
  function saveGlobalCustomLists(lists, document = host.document) {
    const next = normalizeSheetOptions({ ...getSheetOptions(), customLists: cleanCustomLists(lists) });
    sheetCached = next;
    persistJson(SHEET_STORAGE_KEY, next);
    emitChange(document);
    return next.customLists.map((list) => [...list]);
  }

  function openCustomListsDialog(scope, env) {
    const doc = env?.document || host.document;
    if (!doc) return false;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc);
    if (!kit) return false;
    if (!sheetCustomListsController) sheetCustomListsController = createCustomListsController(doc, kit);
    return sheetCustomListsController.open(scope);
  }

  // Entry from the pivot table options dialog (`목록 편집…`): edits the current workbook only.
  function openPivotCustomListsDialog(env) {
    return openCustomListsDialog("workbook", env);
  }

  // Entry from the SHEET options dialog (`사용자 지정 목록 편집…`): edits global settings only.
  function openSheetOptionsCustomListsDialog(env) {
    return openCustomListsDialog("global", env);
  }

  function openSheetOptions(env) {
    const doc = env?.document || host.document;
    if (!doc) return false;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc);
    if (!kit) return false;
    sheetCustomListsController?.resetGlobalPending?.();
    const activateTab = bindDialog(
      doc,
      "sheet-options-dialog",
      "data-sheet-opt-tab",
      "data-sheet-opt-panel",
      "btn-sheet-opt-ok",
      () => {
        const prev = getSheetOptions();
        const next = normalizeSheetOptions({
          defaultFontSizePt: kit.val("sheet-opt-font-size"),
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
          ...readSheetDataForm(kit),
          ...(sheetLayoutController?.getState?.() || {}),
          enterMoveDir: kit.val("sheet-opt-enter-dir"),
          showGridlines: kit.checked("sheet-opt-gridlines"),
          showZeros: kit.checked("sheet-opt-show-zeros"),
          autoRecoverMinutes: kit.val("sheet-opt-autorecover-min"),
          ...readSheetAdvancedForm(doc, kit),
          defaultSaveFormat: kit.val("sheet-opt-save-fmt"),
          a11yLiveCheck: kit.checked("sheet-opt-a11y-live"),
          a11ySound: kit.checked("sheet-opt-a11y-sound"),
          a11ySoundScheme: kit.val("sheet-opt-a11y-sound-scheme"),
          a11yAnimation: kit.checked("sheet-opt-a11y-animation"),
          showFunctionScreenTips: kit.checked("sheet-opt-a11y-fn-screentips"),
          showStartScreen: kit.checked("sheet-opt-a11y-start-screen"),
          miniToolbar: kit.checked("sheet-opt-mini-toolbar"),
          quickAnalysis: kit.checked("sheet-opt-quick-analysis"),
          livePreview: kit.checked("sheet-opt-live-preview"),
          ...(sheetQuickController?.getState?.() || {}),
          ...readProofingForm(doc, "SHEET"),
          ...(sheetProofingController?.getState?.() || {}),
          ribbonCustomization: sheetRibbonCustomizer ? sheetRibbonCustomizer.getCustomization() : prev.ribbonCustomization,
          customLists: sheetCustomListsController?.getPendingGlobalLists?.() ?? prev.customLists,
        });
        sheetCustomListsController?.resetGlobalPending?.();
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
        sheetProofingController = createProofingController(doc, dlgKit, "SHEET", getSheetOptions());
        doc.getElementById("btn-sheet-opt-ac-open")?.addEventListener("click", () => sheetProofingController?.openAutoCorrect?.());
        sheetLayoutController = createLayoutController(doc, dlgKit);
        doc.getElementById("btn-sheet-opt-data-edit-layout")?.addEventListener("click", () => sheetLayoutController?.open?.());
        doc.getElementById("btn-sheet-opt-edit-custom-lists")?.addEventListener("click", () => openSheetOptionsCustomListsDialog({ document: doc }));
        dialog.addEventListener?.("close", () => {
          sheetCustomListsController?.resetGlobalPending?.();
          sheetRibbonCustomizer?.closeMenus?.();
        });
        // Some environments close the dialog without dispatching `close`; cancel and title close
        // still drop the pending draft immediately.
        for (const closer of dialog.querySelectorAll("[data-dialog-close]")) {
          closer.addEventListener("click", () => sheetCustomListsController?.resetGlobalPending?.());
        }
        doc.getElementById("sheet-opt-a11y-sound")?.addEventListener("change", () =>
          syncSoundSchemeControl(doc, "sheet-opt-a11y-sound", "sheet-opt-a11y-sound-scheme")
        );
        bindPairedCheckbox(doc, dlgKit, "sheet-opt-a11y-fn-screentips", "sheet-opt-adv-function-screentips");
        for (const id of ["sheet-opt-enter-enabled", "sheet-opt-auto-decimal", "sheet-opt-quick-recent"]) {
          doc.getElementById(id)?.addEventListener("change", () => syncSheetAdvancedDependents(doc));
        }
        for (const radio of dialog.querySelectorAll('input[name="sheet-opt-calc-mode-radio"]')) {
          radio.addEventListener("change", () => {
            const mode = radio.value || radio.getAttribute?.("value") || "auto";
            const sel = doc.getElementById("sheet-opt-calc-mode");
            if (sel) sel.value = mode;
            const save = doc.getElementById("sheet-opt-calc-save");
            if (save) save.disabled = mode !== "manual";
          });
        }
        for (const id of [
          "sheet-opt-data-pivot-refresh-undo",
          "sheet-opt-data-model-undo",
          "sheet-opt-data-auto-all",
        ]) {
          doc.getElementById(id)?.addEventListener("change", () => syncSheetDataDependents(doc));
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
        doc.getElementById("sheet-opt-a11y-font-size")?.addEventListener("change", () => {
          if (sheetFontSyncGuard) return;
          const sel = doc.getElementById("sheet-opt-a11y-font-size");
          const inp = doc.getElementById("sheet-opt-font-size");
          if (!sel || !inp || inp.value === sel.value) return;
          sheetFontSyncGuard = true;
          try {
            dlgKit?.setVal?.("sheet-opt-font-size", sel.value);
          } finally {
            sheetFontSyncGuard = false;
          }
        });
        doc.getElementById("sheet-opt-font-size")?.addEventListener("change", () => {
          if (sheetFontSyncGuard) return;
          const inp = doc.getElementById("sheet-opt-font-size");
          const sel = doc.getElementById("sheet-opt-a11y-font-size");
          if (!inp || !sel) return;
          const parsed = inRangeInt(inp.value, 1, 409, -1);
          if (parsed < 0) return;
          const str = String(parsed);
          if (sel.value === str) return;
          if (!Array.from(sel.querySelectorAll?.("option") || []).some((o) => o.value === str)) return;
          sheetFontSyncGuard = true;
          try {
            dlgKit?.setSelect?.("sheet-opt-a11y-font-size", str);
          } finally {
            sheetFontSyncGuard = false;
          }
        });
      },
    );
    if (!activateTab) return false;
    sheetFontSyncGuard = true;
    try {
      syncSheetForm(doc, kit);
    } finally {
      sheetFontSyncGuard = false;
    }
    const savedSheetOpts = getSheetOptions();
    sheetRibbonCustomizer?.load?.(savedSheetOpts.ribbonCustomization);
    sheetQuickController?.load?.(savedSheetOpts);
    sheetProofingController?.load?.(savedSheetOpts);
    sheetLayoutController?.load?.(savedSheetOpts);
    syncProofingForm(doc, "SHEET", savedSheetOpts);
    const initialTab = env?.tab || "general";
    activateTab(initialTab);
    kit.openDialog("sheet-options-dialog");
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, doc.getElementById("sheet-options-dialog"));
    if (initialTab === "ribbon") doc.getElementById("sheet-opt-ribbon-source")?.focus?.();
    else if (initialTab === "data") doc.getElementById("sheet-opt-data-pivot-refresh-undo")?.focus?.();
    else if (initialTab === "quick") doc.getElementById("sheet-opt-quick-show")?.focus?.();
    else if (initialTab === "proofing") doc.getElementById("btn-sheet-opt-ac-open")?.focus?.();
    else if (initialTab === "addins") {
      const trigger = doc.querySelector?.('.custom-select[data-select-id="sheet-opt-addins-manage"] .custom-select-trigger');
      (trigger || doc.getElementById("sheet-opt-addins-manage"))?.focus?.();
    }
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
          a11yLiveCheck: kit.checked("slide-opt-a11y-live"),
          a11ySound: kit.checked("slide-opt-a11y-sound"),
          a11ySoundScheme: kit.val("slide-opt-a11y-sound-scheme"),
          a11yScreenTipShortcuts: kit.checked("slide-opt-a11y-shortcuts"),
          showStartScreen: kit.checked("slide-opt-a11y-start-screen"),
          miniToolbar: kit.checked("slide-opt-mini-toolbar"),
          livePreview: kit.checked("slide-opt-live-preview"),
          ...readSlideAdvancedForm(doc, kit),
          ...(slideQuickController?.getState?.() || {}),
          ...readProofingForm(doc, "SLIDE"),
          ...(slideProofingController?.getState?.() || {}),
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
        slideProofingController = createProofingController(doc, dlgKit, "SLIDE", getSlideOptions());
        doc.getElementById("btn-slide-opt-ac-open")?.addEventListener("click", () => slideProofingController?.openAutoCorrect?.());
        doc.getElementById(PROOF_DOM.SLIDE.checkTyping)?.addEventListener("change", () => {
          syncSlideProofDependents(doc);
          slideProofingController?.syncDialogFromDraft?.();
        });
        dialog.addEventListener?.("close", () => slideRibbonCustomizer?.closeMenus?.());
        doc.getElementById("slide-opt-a11y-sound")?.addEventListener("change", () =>
          syncSoundSchemeControl(doc, "slide-opt-a11y-sound", "slide-opt-a11y-sound-scheme")
        );
        bindPairedCheckbox(doc, dlgKit, "slide-opt-a11y-shortcuts", "slide-opt-adv-shortcut-keys");
      },
    );
    if (!activateTab) return false;
    syncSlideForm(doc, kit);
    const savedSlideOpts = getSlideOptions();
    slideRibbonCustomizer?.load?.(savedSlideOpts.ribbonCustomization);
    slideQuickController?.load?.(savedSlideOpts);
    slideProofingController?.load?.(savedSlideOpts);
    syncProofingForm(doc, "SLIDE", savedSlideOpts);
    const initialTab = env?.tab || "general";
    activateTab(initialTab);
    kit.openDialog("slide-options-dialog");
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, doc.getElementById("slide-options-dialog"));
    if (initialTab === "ribbon") doc.getElementById("slide-opt-ribbon-source")?.focus?.();
    else if (initialTab === "quick") doc.getElementById("slide-opt-quick-show")?.focus?.();
    else if (initialTab === "proofing") doc.getElementById("btn-slide-opt-ac-open")?.focus?.();
    else if (initialTab === "addins") {
      const trigger = doc.querySelector?.('.custom-select[data-select-id="slide-opt-addins-manage"] .custom-select-trigger');
      (trigger || doc.getElementById("slide-opt-addins-manage"))?.focus?.();
    }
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

  function setSlideSnapToGuides(shown, document = host.document) {
    if (typeof shown !== "boolean") return getSlideOptions().snapToGuides;
    const prev = getSlideOptions();
    if (prev.snapToGuides === shown) {
      host.__CONSORSOFFICE_SLIDE_CANVAS__?.setSnapEnabled?.(shown);
      return shown;
    }
    const next = normalizeSlideOptions({ ...prev, snapToGuides: shown });
    slideCached = next;
    persistJson(SLIDE_STORAGE_KEY, next);
    host.__CONSORSOFFICE_SLIDE_CANVAS__?.setSnapEnabled?.(next.snapToGuides);
    syncModuleDomOptions("SLIDE", document);
    host.__CONSORSOFFICE_RIBBON_TABS__?.scheduleSync?.();
    return next.snapToGuides;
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
      sheetOpts.errorIndicatorColor !== SHEET_DEFAULTS.errorIndicatorColor ||
      sheetOpts.showFormulas !== SHEET_DEFAULTS.showFormulas ||
      sheetOpts.showRowColumnHeaders !== SHEET_DEFAULTS.showRowColumnHeaders ||
      sheetOpts.showFormulaBar !== SHEET_DEFAULTS.showFormulaBar ||
      !sheetOpts.enterMoveEnabled ||
      sheetOpts.pivotRefreshUndoDisabled !== SHEET_DEFAULTS.pivotRefreshUndoDisabled ||
      sheetOpts.pivotRefreshUndoMinRowsK !== SHEET_DEFAULTS.pivotRefreshUndoMinRowsK ||
      sheetOpts.preferDataModel !== SHEET_DEFAULTS.preferDataModel ||
      sheetOpts.dataModelUndoDisabled !== SHEET_DEFAULTS.dataModelUndoDisabled ||
      sheetOpts.dataModelUndoMinSizeMB !== SHEET_DEFAULTS.dataModelUndoMinSizeMB ||
      sheetOpts.disableDateAutoGroup !== SHEET_DEFAULTS.disableDateAutoGroup ||
      sheetOpts.autoDataConversionAll !== SHEET_DEFAULTS.autoDataConversionAll ||
      sheetOpts.autoDataConversionLeadingZeros !== SHEET_DEFAULTS.autoDataConversionLeadingZeros ||
      sheetOpts.autoDataConversionLongNumbers !== SHEET_DEFAULTS.autoDataConversionLongNumbers ||
      sheetOpts.autoDataConversionScientificE !== SHEET_DEFAULTS.autoDataConversionScientificE ||
      sheetOpts.autoDataConversionDates !== SHEET_DEFAULTS.autoDataConversionDates ||
      sheetOpts.notifyAutoDataConversion !== SHEET_DEFAULTS.notifyAutoDataConversion;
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
    sheetEnterDirection: () => {
      const o = getSheetOptions();
      return o.enterMoveEnabled ? o.enterMoveDir : "none";
    },
    sheetEnterEnabled: () => getSheetOptions().enterMoveEnabled,
    sheetShowFormulas: () => getSheetOptions().showFormulas,
    sheetShowRowColumnHeaders: () => getSheetOptions().showRowColumnHeaders,
    sheetShowFormulaBar: () => getSheetOptions().showFormulaBar,
    sheetAutoInsertDecimal: () => getSheetOptions().autoInsertDecimal,
    sheetRulerUnit: () => getSheetOptions().rulerUnit,
    sheetCommentsMode: () => getSheetOptions().commentsMode,
    sheetDataPivotRefreshUndoDisabled: () => getSheetOptions().pivotRefreshUndoDisabled,
    sheetDataPivotRefreshUndoMinRowsK: () => getSheetOptions().pivotRefreshUndoMinRowsK,
    sheetDataPreferModel: () => getSheetOptions().preferDataModel,
    sheetDataModelUndoDisabled: () => getSheetOptions().dataModelUndoDisabled,
    sheetDataModelUndoMinSizeMB: () => getSheetOptions().dataModelUndoMinSizeMB,
    sheetDataDisableDateAutoGroup: () => getSheetOptions().disableDateAutoGroup,
    sheetDataAutoConversionAll: () => getSheetOptions().autoDataConversionAll,
    sheetDataAutoConversionLeadingZeros: () => getSheetOptions().autoDataConversionLeadingZeros,
    sheetDataAutoConversionLongNumbers: () => getSheetOptions().autoDataConversionLongNumbers,
    sheetDataAutoConversionScientificE: () => getSheetOptions().autoDataConversionScientificE,
    sheetDataAutoConversionDates: () => getSheetOptions().autoDataConversionDates,
    sheetDataNotifyAutoConversion: () => getSheetOptions().notifyAutoDataConversion,
    sheetDataPivotLayout: () => {
      const o = getSheetOptions();
      return {
        subtotals: o.pivotDefaultSubtotals,
        includeFiltered: o.pivotDefaultIncludeFiltered,
        grandTotals: o.pivotDefaultGrandTotals,
        reportLayout: o.pivotDefaultReportLayout,
        repeatLabels: o.pivotDefaultRepeatLabels,
        blankRows: o.pivotDefaultBlankRows,
      };
    },
    sheetDataPivotDefaultSubtotals: () => getSheetOptions().pivotDefaultSubtotals,
    sheetDataPivotDefaultIncludeFiltered: () => getSheetOptions().pivotDefaultIncludeFiltered,
    sheetDataPivotDefaultGrandTotals: () => getSheetOptions().pivotDefaultGrandTotals,
    sheetDataPivotDefaultReportLayout: () => getSheetOptions().pivotDefaultReportLayout,
    sheetDataPivotDefaultRepeatLabels: () => getSheetOptions().pivotDefaultRepeatLabels,
    sheetDataPivotDefaultBlankRows: () => getSheetOptions().pivotDefaultBlankRows,
    sheetCustomLists: () => getSheetOptions().customLists.map((list) => [...list]),
    sheetWorkbookCustomLists,
    hydrateWorkbookCustomLists,
    workbookCustomListsField,
    saveWorkbookCustomLists,
    saveGlobalCustomLists,
    openPivotCustomListsDialog,
    openSheetOptionsCustomListsDialog,
    sheetShowGridlines: () => getSheetOptions().showGridlines,
    sheetShowZeros: () => getSheetOptions().showZeros,
    sheetAutoRecoverMinutes: () => getSheetOptions().autoRecoverMinutes,
    sheetDefaultSaveFormat: () => getSheetOptions().defaultSaveFormat,
    sheetA11yLiveCheck: () => getSheetOptions().a11yLiveCheck,
    sheetA11ySound: () => getSheetOptions().a11ySound,
    sheetA11ySoundScheme: () => getSheetOptions().a11ySoundScheme,
    sheetA11yAnimation: () => getSheetOptions().a11yAnimation,
    sheetMiniToolbar: () => getSheetOptions().miniToolbar,
    sheetQuickAnalysis: () => getSheetOptions().quickAnalysis,
    sheetLivePreview: () => getSheetOptions().livePreview,
    sheetShowFunctionScreenTips: () => getSheetOptions().showFunctionScreenTips,
    sheetShowStartScreen: () => getSheetOptions().showStartScreen,
    sheetShowQuickToolbar: () => getSheetOptions().showQuickToolbar,
    sheetQuickToolbarPosition: () => getSheetOptions().quickToolbarPosition,
    sheetQuickCommands: () => [...getSheetOptions().quickCommands],
    sheetHiddenQuickCommands: () => [...getSheetOptions().hiddenQuickCommands],
    sheetRibbonCustomization: () => getSheetOptions().ribbonCustomization,
    sheetAutoCorrectShowOptionsButton: () => getSheetOptions().autoCorrectShowOptionsButton,
    sheetAutoCorrectTwoCaps: () => getSheetOptions().autoCorrectTwoCaps,
    sheetAutoCorrectCap: () => getSheetOptions().autoCorrectCap,
    sheetAutoCorrectWeekdays: () => getSheetOptions().autoCorrectWeekdays,
    sheetAutoCorrectCapsLock: () => getSheetOptions().autoCorrectCapsLock,
    sheetAutoCorrectKoreanEnglish: () => getSheetOptions().autoCorrectKoreanEnglish,
    sheetAutoCorrectReplaceList: () => getSheetOptions().autoCorrectReplaceList,
    sheetAutoCorrectReplacements: () => getSheetOptions().autoCorrectReplacements.map((pair) => ({ from: pair.from, to: pair.to })),
    sheetAutoFormatHyperlinks: () => getSheetOptions().autoFormatHyperlinks,
    sheetAutoFormatTableRows: () => getSheetOptions().autoFormatTableRows,
    sheetAutoFormatCalcColumns: () => getSheetOptions().autoFormatCalcColumns,
    sheetProofIgnoreUppercase: () => getSheetOptions().proofIgnoreUppercase,
    sheetProofIgnoreNumbers: () => getSheetOptions().proofIgnoreNumbers,
    sheetProofIgnoreAddresses: () => getSheetOptions().proofIgnoreAddresses,
    sheetProofFlagRepeated: () => getSheetOptions().proofFlagRepeated,
    sheetProofMainWordListOnly: () => getSheetOptions().proofMainWordListOnly,
    sheetProofLanguage: () => getSheetOptions().proofLanguage,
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
    slideSelectWordOnSelect: () => getSlideOptions().selectWordOnSelect,
    slideImageQuality: () => getSlideOptions().imageQuality,
    slideShowPopupToolbar: () => getSlideOptions().showPopupToolbar,
    slidePromptKeepInk: () => getSlideOptions().promptKeepInk,
    slideShowRightClickMenu: () => getSlideOptions().showRightClickMenu,
    slidePrintHighQuality: () => getSlideOptions().printHighQuality,
    slideSkipTransitionOnBack: () => getSlideOptions().skipTransitionOnBack,
    slideA11yLiveCheck: () => getSlideOptions().a11yLiveCheck,
    slideA11ySound: () => getSlideOptions().a11ySound,
    slideA11ySoundScheme: () => getSlideOptions().a11ySoundScheme,
    slideMiniToolbar: () => getSlideOptions().miniToolbar,
    slideLivePreview: () => getSlideOptions().livePreview,
    slideA11yScreenTipShortcuts: () => getSlideOptions().a11yScreenTipShortcuts,
    slideShowStartScreen: () => getSlideOptions().showStartScreen,
    slideShowQuickToolbar: () => getSlideOptions().showQuickToolbar,
    slideQuickToolbarPosition: () => getSlideOptions().quickToolbarPosition,
    slideQuickCommands: () => [...getSlideOptions().quickCommands],
    slideHiddenQuickCommands: () => [...getSlideOptions().hiddenQuickCommands],
    slideRibbonCustomization: () => getSlideOptions().ribbonCustomization,
    slideAutoCorrectShowOptionsButton: () => getSlideOptions().autoCorrectShowOptionsButton,
    slideAutoCorrectTwoCaps: () => getSlideOptions().autoCorrectTwoCaps,
    slideAutoCorrectCap: () => getSlideOptions().autoCorrectCap,
    slideAutoCorrectWeekdays: () => getSlideOptions().autoCorrectWeekdays,
    slideAutoCorrectCapsLock: () => getSlideOptions().autoCorrectCapsLock,
    slideAutoCorrectKoreanEnglish: () => getSlideOptions().autoCorrectKoreanEnglish,
    slideAutoCorrectReplaceList: () => getSlideOptions().autoCorrectReplaceList,
    slideAutoCorrectReplacements: () => getSlideOptions().autoCorrectReplacements.map((pair) => ({ from: pair.from, to: pair.to })),
    slideAutoFormatHyperlinks: () => getSlideOptions().autoFormatHyperlinks,
    slideAutoFormatTableRows: () => getSlideOptions().autoFormatTableRows,
    slideAutoFormatCalcColumns: () => getSlideOptions().autoFormatCalcColumns,
    slideProofIgnoreUppercase: () => getSlideOptions().proofIgnoreUppercase,
    slideProofIgnoreNumbers: () => getSlideOptions().proofIgnoreNumbers,
    slideProofIgnoreAddresses: () => getSlideOptions().proofIgnoreAddresses,
    slideProofFlagRepeated: () => getSlideOptions().proofFlagRepeated,
    slideProofMainWordListOnly: () => getSlideOptions().proofMainWordListOnly,
    slideProofCheckTyping: () => getSlideOptions().proofCheckTyping,
    slideProofHideErrors: () => getSlideOptions().proofHideErrors,
    slideProofConfusedWords: () => getSlideOptions().proofConfusedWords,
    slideProofMarkGrammar: () => getSlideOptions().proofMarkGrammar,
    getSlideRibbonCustomizer: () => slideRibbonCustomizer,
    playSlideFeedbackSound,
    setSheetShowZeros,
    setSlideSnapToGuides,
    setSlideSkipTransitionOnBack,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
