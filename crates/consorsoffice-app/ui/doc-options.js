(function (host) {
  "use strict";

  // 파일 ▸ 옵션 (`일반` · `표시` · `언어 교정` · `저장` · `언어` · `접근성` · `고급` · `리본 사용자 지정` ·
  // `빠른 실행 도구 모음` · `보안 센터`, PD-462 + PD-471 + PD-1119 + PD-1136 + PD-1143).
  // Keeps every existing `표시` behavior 100% intact and wires all 10 tabs backed by localStorage
  // to live editor state (author name/initials, auto-correct, save format, ruler unit, drag-edit,
  // full 2-column ribbon customizer + tree + rename/symbols + import/export + keyboard shortcuts,
  // 2-column quick access toolbar customizer, and privacy warnings).

  const rc = () => host.__CONSORSOFFICE_DOC_RIBBON_CUSTOM__ || null;

  const STORAGE_KEY = "consorsoffice.doc-options";
  const TAB_MARKS_ATTR = "eoShowTabMarks";
  const RULER_UNIT_ATTR = "eoRulerUnit";
  const MARK_SWITCHES = [
    ["doc-opt-para-marks", "btn-toggle-para-marks", "showParaMarks"],
    ["doc-opt-ctrl-marks", "btn-toggle-ctrl-marks", "showCtrlMarks"],
  ];
  const SAVE_FORMATS = ["docx", "odt", "hwpx", "rtf"];
  const SHARE_PRECISION_DOCS = ["current"];
  const SAVE_PATH_MAX = 260;
  const RULER_UNITS = ["cm", "mm", "in", "pt"];
  const PASTE_MODES = ["keep", "merge", "text"];
  // 고급 탭 선택 목록 (PD-1169): 실캡처에 보이는 선택지만 둔다.
  const ADV_UPDATE_STYLE_MATCHES = ["keepBullets"];
  const ADV_DEFAULT_PARAGRAPH_STYLES = ["normal"];
  const ADV_PASTE_SAME_DOC = ["keepSource"];
  const ADV_PASTE_CROSS_DOC = ["keepSource"];
  const ADV_PASTE_STYLE_CONFLICTS = ["useDestination"];
  const ADV_PICTURE_FORMATS = ["inline"];
  const ADV_DOC_SCOPES = ["current"];
  const ADV_IMAGE_RESOLUTIONS = ["220"];
  const ADV_FIELD_SHADINGS = ["never", "selected"];
  const ADV_DRAFT_FONT_NAMES = ["dotum"];
  const ADV_DRAFT_FONT_SIZES = ["10"];
  const ADV_DEFAULT_TRAYS = ["printerSetting"];
  const ADV_MAIL_ADDRESS_MAX = 260;
  const ADV_MIRROR_PAIRS = Object.freeze([
    ["doc-opt-a11y-expand-headings", "doc-opt-adv-expand-headings"],
    ["doc-opt-a11y-sound", "doc-opt-adv-notify-sound"],
    ["doc-opt-a11y-animation", "doc-opt-adv-notify-animation"],
    ["doc-opt-a11y-shortcuts", "doc-opt-adv-shortcut-keys"],
  ]);
  const ADV_SUB_CONTROLS = Object.freeze([
    ["doc-opt-adv-overtype-control", Object.freeze(["doc-opt-adv-overtype-mode"])],
    ["doc-opt-adv-track-formatting", Object.freeze(["doc-opt-adv-track-formatting-errors"])],
    ["doc-opt-adv-use-draft-font", Object.freeze(["doc-opt-adv-draft-font-name", "doc-opt-adv-draft-font-size"])],
    ["doc-opt-adv-quick-recent", Object.freeze(["doc-opt-adv-quick-recent-count"])],
  ]);
  const SOUND_SCHEMES = ["modern", "classic"];
  const OFFICE_BACKGROUNDS = ["clouds", "none"];
  const PROOF_WRITING_STYLES = ["suggestion", "grammar"];
  const DEFAULT_REPLACEMENTS = Object.freeze([
    Object.freeze({ from: "(c)", to: "\u00A9" }),
    Object.freeze({ from: "(r)", to: "\u00AE" }),
    Object.freeze({ from: "(tm)", to: "\u2122" }),
  ]);
  const DOC_LANGUAGES = ["ko-KR", "en-US", "en-GB", "ja-JP", "zh-CN", "zh-TW"];
  const LANGUAGE_NAMES = Object.freeze({
    "ko-KR": "한국어", "en-US": "영어(미국)", "en-GB": "영어(영국)", "ja-JP": "일본어",
    "zh-CN": "중국어(간체)", "zh-TW": "중국어(번체)",
  });
  const SYSTEM_DISPLAY = "system";
  const SYSTEM_DISPLAY_LANGUAGE = "ko-KR";
  const DISPLAY_LANGUAGE_DEFS = Object.freeze([
    ["af-ZA", "아프리칸스어", "Afrikaans"],
    ["sq-AL", "알바니아어", "shqip"],
    ["am-ET", "암하라어", "አማርኛ"],
    ["ar-SA", "아랍어", "العربية"],
    ["hy-AM", "아르메니아어", "հայերեն"],
    ["as-IN", "아삼어", "অসমীয়া"],
    ["az-Latn-AZ", "아제르바이잔어", "Azərbaycan dili"],
    ["be-BY", "벨라루스어", "беларуская"],
    ["bg-BG", "불가리아어", "български"],
    ["ca-ES", "카탈루냐어", "català"],
    ["zh-CN", "중국어(간체)", "中文(简体)"],
    ["zh-TW", "중국어(번체)", "中文(繁體)"],
    ["hr-HR", "크로아티아어", "hrvatski"],
    ["cs-CZ", "체코어", "čeština"],
    ["da-DK", "덴마크어", "dansk"],
    ["nl-NL", "네덜란드어", "Nederlands"],
    ["en-US", "영어(미국)", "English"],
    ["en-GB", "영어(영국)", "English"],
    ["et-EE", "에스토니아어", "eesti"],
    ["fil-PH", "필리핀어", "Filipino"],
    ["fi-FI", "핀란드어", "suomi"],
    ["fr-FR", "프랑스어", "français"],
    ["gl-ES", "갈리시아어", "galego"],
    ["ka-GE", "조지아어", "ქართული"],
    ["de-DE", "독일어", "Deutsch"],
    ["el-GR", "그리스어", "Ελληνικά"],
    ["gu-IN", "구자라트어", "ગુજરાતી"],
    ["he-IL", "히브리어", "עברית"],
    ["hi-IN", "힌디어", "हिन्दी"],
    ["hu-HU", "헝가리어", "magyar"],
    ["is-IS", "아이슬란드어", "íslenska"],
    ["id-ID", "인도네시아어", "Bahasa Indonesia"],
    ["ga-IE", "아일랜드어", "Gaeilge"],
    ["it-IT", "이탈리아어", "italiano"],
    ["ja-JP", "일본어", "日本語"],
    ["kn-IN", "칸나다어", "ಕನ್ನಡ"],
    ["kk-KZ", "카자흐어", "қазақ тілі"],
    ["km-KH", "크메르어", "ខ្មែរ"],
    ["sw-KE", "스와힐리어", "Kiswahili"],
    ["kok-IN", "콘칸어", "कोंकणी"],
    ["ko-KR", "한국어", "한국어"],
    ["ky-KG", "키르기스어", "кыргызча"],
    ["lv-LV", "라트비아어", "latviešu"],
    ["lt-LT", "리투아니아어", "lietuvių"],
    ["lb-LU", "룩셈부르크어", "Lëtzebuergesch"],
    ["mk-MK", "마케도니아어", "македонски"],
    ["ms-MY", "말레이어", "Bahasa Melayu"],
  ]);
  const DISPLAY_LANGUAGE_NAMES = Object.freeze(Object.fromEntries(DISPLAY_LANGUAGE_DEFS.map(([code, ko]) => [code, ko])));
  const DISPLAY_LANGUAGES = Object.freeze([SYSTEM_DISPLAY, ...DISPLAY_LANGUAGE_DEFS.map(([code]) => code)]);
  const RIBBON_TAB_DEFS = Object.freeze([
    ["home", "홈"],
    ["insert", "삽입"],
    ["design", "디자인"],
    ["layout", "레이아웃"],
    ["reference", "참조"],
    ["review", "검토"],
    ["view", "보기"],
    ["pen", "펜"],
    ["ai", "AI 도구"],
  ]);
  const RIBBON_TABS = Object.freeze(RIBBON_TAB_DEFS.map(([k]) => k));
  const RIBBON_TAB_LABELS = Object.freeze(Object.fromEntries(RIBBON_TAB_DEFS));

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
  const ALL_QUICK_COMMANDS = Object.freeze(QUICK_CMD_DEFS.map(([k]) => k));
  const DEFAULT_QUICK_COMMANDS = Object.freeze(["new", "open", "save", "undo", "redo", "print"]);
  const QUICK_CMD_MAP = Object.freeze(Object.fromEntries(QUICK_CMD_DEFS.map(([k, label, icon]) => [k, { key: k, label, icon }])));
  const QUICK_SEPARATOR = "separator";
  const QUICK_LEGACY_TO_CMD = Object.freeze({
    new: "file.new",
    open: "file.open",
    save: "file.save",
    undo: "edit.undo",
    redo: "edit.redo",
    print: "file.print",
    cut: "edit.cut",
    copy: "edit.copy",
    paste: "edit.paste",
    find: "edit.find",
    table: "insert.table",
    comment: "review.comment",
  });
  const QUICK_CMD_TO_LEGACY = Object.freeze(Object.fromEntries(Object.entries(QUICK_LEGACY_TO_CMD).map(([key, id]) => [id, key])));

  const DEFAULTS = Object.freeze({
    // 표시 (PD-462 + PD-1119)
    tabMarks: false,
    showSpaces: false,
    showHighlight: true,
    printBackground: false,
    showPageGap: true,
    showHidden: true,
    showOptionalHyphens: false,
    showAnchors: false,
    showOptionalBreaks: false,
    docTooltips: true,
    printDrawings: true,
    printHidden: false,
    printUpdateFields: false,
    printUpdateLinks: false,
    printDocProps: false,
    // 일반 (PD-1146)
    userName: "작성자",
    userInitials: "",
    alwaysUsePersonal: false,
    officeBackground: "clouds",
    miniToolbar: true,
    livePreview: true,
    keepPageColor: false,
    // 언어 교정 (PD-1150)
    autoCorrectQuotes: false,
    autoCorrectArrows: false,
    autoCorrectCap: false,
    autoCorrectShowOptionsButton: true,
    autoCorrectTwoCaps: true,
    autoCorrectTableCaps: true,
    autoCorrectWeekdays: true,
    autoCorrectCapsLock: true,
    autoCorrectKoreanEnglish: true,
    autoCorrectReplaceList: true,
    autoCorrectReplacements: DEFAULT_REPLACEMENTS,
    autoCorrectOrdinals: true,
    autoCorrectDashes: true,
    proofIgnoreUppercase: true,
    proofIgnoreNumbers: true,
    proofIgnoreAddresses: true,
    proofFlagRepeated: true,
    proofMainWordListOnly: false,
    proofCheckTyping: true,
    proofMarkGrammar: true,
    proofConfusedWords: true,
    proofEditorRefine: true,
    proofReadability: false,
    proofWritingStyle: "suggestion",
    proofHideCurrentDoc: false,
    proofExceptionDoc: "current",
    // 저장 (PD-1151)
    defaultSaveFormat: "docx",
    autoRecoverMinutes: 10,
    autoSaveCloud: true,
    autoRecoverEnabled: true,
    keepRecoveredVersion: true,
    autoRecoverPath: "%APPDATA%\\ConsorsOffice\\AutoRecover\\",
    backstageOffOnShortcut: false,
    showAdditionalSaveLocations: true,
    defaultSaveToComputer: false,
    localFilePath: "%USERPROFILE%\\Documents\\",
    templateFilePath: "",
    serverDraftPath: "%LOCALAPPDATA%\\ConsorsOffice\\ServerDraft\\",
    sharePrecisionDoc: "current",
    embedFonts: false,
    embedFontsUsedOnly: false,
    embedFontsExcludeSystem: true,
    cacheDays: 14,
    cacheDeleteOnClose: false,
    // 언어 (PD-1119, PD-1144)
    defaultLanguage: "ko-KR",
    displayLanguages: Object.freeze([SYSTEM_DISPLAY, "ko-KR"]),
    authoringLanguages: Object.freeze(["ko-KR", "en-US"]),
    // 접근성 (PD-1119, PD-1136)
    a11yLiveCheck: false,
    a11ySound: false,
    a11ySoundScheme: "modern",
    a11yAnimation: true,
    a11yScreenTipShortcuts: true,
    showStartScreen: true,
    a11yExpandHeadings: false,
    // 고급 (PD-1169)
    rulerUnit: "cm",
    dragDropEdit: true,
    ctrlClickLink: true,
    defaultPasteMode: "keep",
    showBookmarks: false,
    showTextBounds: false,
    advTypingReplaces: true,
    advSelectWord: true,
    advDrawingCanvas: false,
    advSmartParagraph: true,
    advSmartCursor: true,
    advOvertypeControl: false,
    advOvertypeMode: false,
    advPromptUpdateStyle: false,
    advStandardListStyle: false,
    advTrackFormatting: false,
    advTrackFormattingErrors: false,
    advUpdateStyleMatch: "keepBullets",
    advClickAndType: true,
    advDefaultParagraphStyle: "normal",
    advAutoComplete: true,
    advNoScreenshotHyperlink: false,
    advPasteSameDoc: "keepSource",
    advPasteCrossDoc: "keepSource",
    advPasteStyleConflict: "useDestination",
    advPictureFormat: "inline",
    advKeepBullets: true,
    advPasteInsertKey: false,
    advShowPasteOptions: true,
    advAutoAdjustFormatting: true,
    advImageScope: "current",
    advDiscardEditData: false,
    advNoCompress: false,
    advImageResolution: "220",
    advChartScope: "current",
    advChartProperties: true,
    advShowBgPrintLayout: false,
    advShowTextWrapped: false,
    advPicturePlaceholders: false,
    advShowDrawings: true,
    advShowTextAnimation: true,
    advShowSmartTags: true,
    advShowCropMarks: true,
    advShowFieldCodes: false,
    advFieldShading: "never",
    advUseDraftFont: false,
    advDraftFontName: "dotum",
    advDraftFontSize: "10",
    advPrinterFonts: false,
    advRecentDocs: 25,
    advQuickRecent: false,
    advQuickRecentCount: 4,
    advPinnedFolders: 5,
    advStyleAreaWidth: 0,
    advPixelUnit: false,
    advHScrollbar: true,
    advVScrollbar: true,
    advVRuler: true,
    advOptimizeCharPosition: false,
    advDisableHwAccel: false,
    advDragUpdate: true,
    advSubpixel: true,
    advPrintDraft: false,
    advPrintBackground: true,
    advPrintReverse: false,
    advPrintXmlTags: false,
    advPrintFieldCodes: false,
    advPrintUpdateTracked: true,
    advPrintFrontDuplex: false,
    advPrintBackDuplex: false,
    advScalePaper: true,
    advDefaultTray: "printerSetting",
    advPrintDocScope: "current",
    advPrintPostscript: false,
    advPrintFormData: false,
    advConfirmSaveTemplate: false,
    advAlwaysBackup: false,
    advRemoteCopyUpdate: false,
    advBackgroundSave: true,
    advFidelityScope: "current",
    advSaveFormText: false,
    advIncludeLanguage: true,
    advConfirmFormatConvert: false,
    advUpdateLinksOpen: true,
    advAllowOpenDraft: false,
    advBackgroundRepaginate: true,
    advShowAddinErrors: false,
    advMailAddress: "",
    advLayoutScope: "current",
    advLayoutSpaceUnderline: false,
    advLayoutTableLine: false,
    advLayoutBalanceSbcs: false,
    advLayoutBackslashYen: false,
    advLayoutExactLineCenter: false,
    advLayoutShiftReturnSpacing: false,
    advLayoutTrailingSpaceUnderline: false,
    advLayoutLineBreakRules: false,
    // 리본 사용자 지정 / 빠른 실행 도구 모음 (PD-1119, PD-1143)
    hiddenRibbonTabs: Object.freeze([]),
    ribbonTabOrder: RIBBON_TABS,
    ribbonConfig: null,
    customShortcuts: Object.freeze({}),
    hiddenQuickCommands: Object.freeze([]),
    quickCommands: DEFAULT_QUICK_COMMANDS,
    showQuickToolbar: true,
    quickToolbarPosition: "above",
    quickShowLabels: false,
    quickLabels: Object.freeze({}),
    // 보안 센터 (PD-1119)
    privacyWarnReview: false,
    privacyRemoveOnSave: false,
  });

  let options = { ...DEFAULTS };

  function cleanList(value, allowed) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const item of value) {
      if (typeof item === "string" && allowed.includes(item) && !out.includes(item)) out.push(item);
      if (out.length >= allowed.length) break;
    }
    return out;
  }

  function allQuickKeys() {
    const keys = [...ALL_QUICK_COMMANDS];
    const cmds = rc()?.COMMANDS;
    if (Array.isArray(cmds)) {
      for (const c of cmds) {
        const key = QUICK_CMD_TO_LEGACY[c.id] || c.id;
        if (typeof key === "string" && key && !keys.includes(key)) keys.push(key);
      }
    }
    if (!keys.includes(QUICK_SEPARATOR)) keys.push(QUICK_SEPARATOR);
    return keys;
  }

  function quickKeyToCmdId(key) {
    if (QUICK_LEGACY_TO_CMD[key]) return QUICK_LEGACY_TO_CMD[key];
    return rc()?.CMD_BY_ID?.[key] ? key : "";
  }

  function quickMetaOf(key) {
    if (key === QUICK_SEPARATOR) return { key, label: "구분 기호", icon: "separator", cmdId: "" };
    const legacy = QUICK_CMD_MAP[key];
    const cmdId = quickKeyToCmdId(key);
    const cmd = cmdId ? rc()?.CMD_BY_ID?.[cmdId] : null;
    return { key, label: legacy?.label || cmd?.label || key, icon: legacy?.icon || cmd?.icon || "file-plus", cmdId };
  }

  function cleanQuickList(value, limit = 64) {
    if (!Array.isArray(value)) return [];
    const allowed = allQuickKeys();
    const out = [];
    for (const item of value) {
      if (typeof item !== "string" || !allowed.includes(item)) continue;
      if (item !== QUICK_SEPARATOR && out.includes(item)) continue;
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }

  function cleanQuickLabels(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const allowed = new Set(allQuickKeys());
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
      if (!allowed.has(key) || key === QUICK_SEPARATOR) continue;
      const label = cleanStr(value, 64, "");
      if (label) out[key] = label;
    }
    return out;
  }

  function cleanFullOrder(value, allowed) {
    const partial = cleanList(value, allowed);
    for (const item of allowed) {
      if (!partial.includes(item)) partial.push(item);
    }
    return partial;
  }

  function clampInt(v, lo, hi, fallback) {
    if (typeof v === "number") {
      return Number.isInteger(v) && v >= lo && v <= hi ? v : fallback;
    }
    if (typeof v !== "string") return fallback;
    const trimmed = v.trim();
    if (!/^[0-9]+$/.test(trimmed)) return fallback;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n >= lo && n <= hi ? n : fallback;
  }

  function cleanStr(v, maxLen, fallback) {
    if (typeof v !== "string") return fallback;
    const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
    if (!s || [...s].length > maxLen) return fallback;
    return s;
  }

  function pick(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
  }

  function cleanReplacements(raw) {
    if (!Array.isArray(raw)) return DEFAULT_REPLACEMENTS.map((item) => ({ ...item }));
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const from = cleanStr(item.from, 32, "");
      const to = typeof item.to === "string" ? item.to.replace(/[\u0000-\u001f\u007f-\u009f]/g, "") : "";
      if (!from || !to || [...to].length > 32 || out.some((pair) => pair.from === from)) continue;
      out.push({ from, to });
      if (out.length >= 64) break;
    }
    return out;
  }

  function load() {
    try {
      const storage = host.localStorage;
      const stored = storage?.getItem(STORAGE_KEY);
      const raw = JSON.parse(stored ?? "null");
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        options = { ...DEFAULTS };
        return;
      }
      const hiddenQuick = cleanList(raw.hiddenQuickCommands, DEFAULT_QUICK_COMMANDS);
      const quickCommands = Array.isArray(raw.quickCommands)
        ? cleanQuickList(raw.quickCommands)
        : DEFAULT_QUICK_COMMANDS.filter((k) => !hiddenQuick.includes(k));
      const derivedHiddenQuick = DEFAULT_QUICK_COMMANDS.filter((k) => !quickCommands.includes(k));
      const ribbonApi = rc();
      const legacyHiddenTabs = cleanList(raw.hiddenRibbonTabs, RIBBON_TABS);
      const legacyTabOrder = cleanFullOrder(raw.ribbonTabOrder, RIBBON_TABS);
      const ribbonConfig = ribbonApi
        ? ribbonApi.normalizeConfig(raw.ribbonConfig, legacyTabOrder, legacyHiddenTabs)
        : null;
      const customShortcuts = ribbonApi ? ribbonApi.cleanShortcuts(raw.customShortcuts) : {};
      const derivedHiddenTabs = ribbonConfig ? ribbonApi.deriveHiddenTabs(ribbonConfig) : legacyHiddenTabs;
      const derivedTabOrder = ribbonConfig ? ribbonApi.deriveTabOrder(ribbonConfig) : legacyTabOrder;
      const rawDisplay = Array.isArray(raw.displayLanguages) ? cleanList(raw.displayLanguages, DISPLAY_LANGUAGES) : [];
      const displayLanguages = rawDisplay.length ? rawDisplay : [...DEFAULTS.displayLanguages];
      const rawAuthoring = Array.isArray(raw.authoringLanguages) ? cleanList(raw.authoringLanguages, DOC_LANGUAGES) : [];
      let authoringLanguages;
      if (rawAuthoring.length) {
        authoringLanguages = rawAuthoring;
      } else {
        const preferred = DOC_LANGUAGES.includes(raw.defaultLanguage) ? raw.defaultLanguage : "ko-KR";
        authoringLanguages = [preferred, ...DEFAULTS.authoringLanguages].filter((code, index, all) => all.indexOf(code) === index);
      }
      const defaultLanguage = authoringLanguages[0] || "ko-KR";
      options = {
        tabMarks: raw.tabMarks === true,
        showSpaces: raw.showSpaces === true,
        showHighlight: raw.showHighlight !== false,
        printBackground: raw.printBackground === true,
        showPageGap: raw.showPageGap !== false,
        showHidden: raw.showHidden !== false,
        showOptionalHyphens: raw.showOptionalHyphens === true,
        showAnchors: raw.showAnchors === true,
        showOptionalBreaks: raw.showOptionalBreaks === true,
        docTooltips: raw.docTooltips !== false,
        printDrawings: raw.printDrawings !== false,
        printHidden: raw.printHidden === true,
        printUpdateFields: raw.printUpdateFields === true,
        printUpdateLinks: raw.printUpdateLinks === true,
        printDocProps: raw.printDocProps === true,
        userName: cleanStr(raw.userName, 64, DEFAULTS.userName),
        userInitials: cleanStr(raw.userInitials, 16, ""),
        alwaysUsePersonal: raw.alwaysUsePersonal === true,
        officeBackground: OFFICE_BACKGROUNDS.includes(raw.officeBackground) ? raw.officeBackground : "clouds",
        miniToolbar: raw.miniToolbar !== false,
        livePreview: raw.livePreview !== false,
        keepPageColor: raw.keepPageColor === true,
        autoCorrectQuotes: raw.autoCorrectQuotes === true,
        autoCorrectArrows: raw.autoCorrectArrows === true,
        autoCorrectCap: raw.autoCorrectCap === true,
        autoCorrectShowOptionsButton: raw.autoCorrectShowOptionsButton !== false,
        autoCorrectTwoCaps: raw.autoCorrectTwoCaps !== false,
        autoCorrectTableCaps: raw.autoCorrectTableCaps !== false,
        autoCorrectWeekdays: raw.autoCorrectWeekdays !== false,
        autoCorrectCapsLock: raw.autoCorrectCapsLock !== false,
        autoCorrectKoreanEnglish: raw.autoCorrectKoreanEnglish !== false,
        autoCorrectReplaceList: raw.autoCorrectReplaceList !== false,
        autoCorrectReplacements: cleanReplacements(raw.autoCorrectReplacements),
        autoCorrectOrdinals: raw.autoCorrectOrdinals !== false,
        autoCorrectDashes: raw.autoCorrectDashes !== false,
        proofIgnoreUppercase: raw.proofIgnoreUppercase !== false,
        proofIgnoreNumbers: raw.proofIgnoreNumbers !== false,
        proofIgnoreAddresses: raw.proofIgnoreAddresses !== false,
        proofFlagRepeated: raw.proofFlagRepeated !== false,
        proofMainWordListOnly: raw.proofMainWordListOnly === true,
        proofCheckTyping: raw.proofCheckTyping !== false,
        proofMarkGrammar: raw.proofMarkGrammar !== false,
        proofConfusedWords: raw.proofConfusedWords !== false,
        proofEditorRefine: raw.proofEditorRefine !== false,
        proofReadability: raw.proofReadability === true,
        proofWritingStyle: PROOF_WRITING_STYLES.includes(raw.proofWritingStyle) ? raw.proofWritingStyle : "suggestion",
        proofHideCurrentDoc: raw.proofHideCurrentDoc === true,
        proofExceptionDoc: cleanStr(raw.proofExceptionDoc, 64, "current") || "current",
        defaultSaveFormat: SAVE_FORMATS.includes(raw.defaultSaveFormat) ? raw.defaultSaveFormat : "docx",
        autoRecoverMinutes: clampInt(raw.autoRecoverMinutes, 1, 120, 10),
        autoSaveCloud: raw.autoSaveCloud !== false,
        autoRecoverEnabled: raw.autoRecoverEnabled !== false,
        keepRecoveredVersion: raw.keepRecoveredVersion !== false,
        autoRecoverPath: cleanStr(raw.autoRecoverPath, SAVE_PATH_MAX, DEFAULTS.autoRecoverPath),
        backstageOffOnShortcut: raw.backstageOffOnShortcut === true,
        showAdditionalSaveLocations: raw.showAdditionalSaveLocations !== false,
        defaultSaveToComputer: raw.defaultSaveToComputer === true,
        localFilePath: cleanStr(raw.localFilePath, SAVE_PATH_MAX, DEFAULTS.localFilePath),
        templateFilePath: cleanStr(raw.templateFilePath, SAVE_PATH_MAX, ""),
        serverDraftPath: cleanStr(raw.serverDraftPath, SAVE_PATH_MAX, DEFAULTS.serverDraftPath),
        sharePrecisionDoc: SHARE_PRECISION_DOCS.includes(raw.sharePrecisionDoc) ? raw.sharePrecisionDoc : "current",
        embedFonts: raw.embedFonts === true,
        embedFontsUsedOnly: raw.embedFontsUsedOnly === true,
        embedFontsExcludeSystem: raw.embedFontsExcludeSystem !== false,
        cacheDays: clampInt(raw.cacheDays, 1, 365, 14),
        cacheDeleteOnClose: raw.cacheDeleteOnClose === true,
        defaultLanguage,
        displayLanguages,
        authoringLanguages,
        a11yLiveCheck: raw.a11yLiveCheck === true,
        a11ySound: raw.a11ySound === true,
        a11ySoundScheme: SOUND_SCHEMES.includes(raw.a11ySoundScheme) ? raw.a11ySoundScheme : "modern",
        a11yAnimation: raw.a11yAnimation !== false,
        a11yScreenTipShortcuts: raw.a11yScreenTipShortcuts !== false,
        showStartScreen: raw.showStartScreen !== false,
        a11yExpandHeadings: raw.a11yExpandHeadings === true,
        rulerUnit: RULER_UNITS.includes(raw.rulerUnit) ? raw.rulerUnit : "cm",
        dragDropEdit: raw.dragDropEdit !== false,
        ctrlClickLink: raw.ctrlClickLink !== false,
        defaultPasteMode: PASTE_MODES.includes(raw.defaultPasteMode) ? raw.defaultPasteMode : "keep",
        showBookmarks: raw.showBookmarks === true,
        showTextBounds: raw.showTextBounds === true,
        advTypingReplaces: raw.advTypingReplaces !== false,
        advSelectWord: raw.advSelectWord !== false,
        advDrawingCanvas: raw.advDrawingCanvas === true,
        advSmartParagraph: raw.advSmartParagraph !== false,
        advSmartCursor: raw.advSmartCursor !== false,
        advOvertypeControl: raw.advOvertypeControl === true,
        advOvertypeMode: raw.advOvertypeMode === true,
        advPromptUpdateStyle: raw.advPromptUpdateStyle === true,
        advStandardListStyle: raw.advStandardListStyle === true,
        advTrackFormatting: raw.advTrackFormatting === true,
        advTrackFormattingErrors: raw.advTrackFormattingErrors === true,
        advUpdateStyleMatch: pick(raw.advUpdateStyleMatch, ADV_UPDATE_STYLE_MATCHES, "keepBullets"),
        advClickAndType: raw.advClickAndType !== false,
        advDefaultParagraphStyle: pick(raw.advDefaultParagraphStyle, ADV_DEFAULT_PARAGRAPH_STYLES, "normal"),
        advAutoComplete: raw.advAutoComplete !== false,
        advNoScreenshotHyperlink: raw.advNoScreenshotHyperlink === true,
        advPasteSameDoc: pick(raw.advPasteSameDoc, ADV_PASTE_SAME_DOC, "keepSource"),
        advPasteCrossDoc: pick(raw.advPasteCrossDoc, ADV_PASTE_CROSS_DOC, "keepSource"),
        advPasteStyleConflict: pick(raw.advPasteStyleConflict, ADV_PASTE_STYLE_CONFLICTS, "useDestination"),
        advPictureFormat: pick(raw.advPictureFormat, ADV_PICTURE_FORMATS, "inline"),
        advKeepBullets: raw.advKeepBullets !== false,
        advPasteInsertKey: raw.advPasteInsertKey === true,
        advShowPasteOptions: raw.advShowPasteOptions !== false,
        advAutoAdjustFormatting: raw.advAutoAdjustFormatting !== false,
        advImageScope: pick(raw.advImageScope, ADV_DOC_SCOPES, "current"),
        advDiscardEditData: raw.advDiscardEditData === true,
        advNoCompress: raw.advNoCompress === true,
        advImageResolution: pick(raw.advImageResolution, ADV_IMAGE_RESOLUTIONS, "220"),
        advChartScope: pick(raw.advChartScope, ADV_DOC_SCOPES, "current"),
        advChartProperties: raw.advChartProperties !== false,
        advShowBgPrintLayout: raw.advShowBgPrintLayout === true,
        advShowTextWrapped: raw.advShowTextWrapped === true,
        advPicturePlaceholders: raw.advPicturePlaceholders === true,
        advShowDrawings: raw.advShowDrawings !== false,
        advShowTextAnimation: raw.advShowTextAnimation !== false,
        advShowSmartTags: raw.advShowSmartTags !== false,
        advShowCropMarks: raw.advShowCropMarks !== false,
        advShowFieldCodes: raw.advShowFieldCodes === true,
        advFieldShading: pick(raw.advFieldShading, ADV_FIELD_SHADINGS, "never"),
        advUseDraftFont: raw.advUseDraftFont === true,
        advDraftFontName: pick(raw.advDraftFontName, ADV_DRAFT_FONT_NAMES, "dotum"),
        advDraftFontSize: pick(raw.advDraftFontSize, ADV_DRAFT_FONT_SIZES, "10"),
        advPrinterFonts: raw.advPrinterFonts === true,
        advRecentDocs: clampInt(raw.advRecentDocs, 0, 50, 25),
        advQuickRecent: raw.advQuickRecent === true,
        advQuickRecentCount: clampInt(raw.advQuickRecentCount, 0, 50, 4),
        advPinnedFolders: clampInt(raw.advPinnedFolders, 0, 50, 5),
        advStyleAreaWidth: clampInt(raw.advStyleAreaWidth, 0, 10, 0),
        advPixelUnit: raw.advPixelUnit === true,
        advHScrollbar: raw.advHScrollbar !== false,
        advVScrollbar: raw.advVScrollbar !== false,
        advVRuler: raw.advVRuler !== false,
        advOptimizeCharPosition: raw.advOptimizeCharPosition === true,
        advDisableHwAccel: raw.advDisableHwAccel === true,
        advDragUpdate: raw.advDragUpdate !== false,
        advSubpixel: raw.advSubpixel !== false,
        advPrintDraft: raw.advPrintDraft === true,
        advPrintBackground: raw.advPrintBackground !== false,
        advPrintReverse: raw.advPrintReverse === true,
        advPrintXmlTags: raw.advPrintXmlTags === true,
        advPrintFieldCodes: raw.advPrintFieldCodes === true,
        advPrintUpdateTracked: raw.advPrintUpdateTracked !== false,
        advPrintFrontDuplex: raw.advPrintFrontDuplex === true,
        advPrintBackDuplex: raw.advPrintBackDuplex === true,
        advScalePaper: raw.advScalePaper !== false,
        advDefaultTray: pick(raw.advDefaultTray, ADV_DEFAULT_TRAYS, "printerSetting"),
        advPrintDocScope: pick(raw.advPrintDocScope, ADV_DOC_SCOPES, "current"),
        advPrintPostscript: raw.advPrintPostscript === true,
        advPrintFormData: raw.advPrintFormData === true,
        advConfirmSaveTemplate: raw.advConfirmSaveTemplate === true,
        advAlwaysBackup: raw.advAlwaysBackup === true,
        advRemoteCopyUpdate: raw.advRemoteCopyUpdate === true,
        advBackgroundSave: raw.advBackgroundSave !== false,
        advFidelityScope: pick(raw.advFidelityScope, ADV_DOC_SCOPES, "current"),
        advSaveFormText: raw.advSaveFormText === true,
        advIncludeLanguage: raw.advIncludeLanguage !== false,
        advConfirmFormatConvert: raw.advConfirmFormatConvert === true,
        advUpdateLinksOpen: raw.advUpdateLinksOpen !== false,
        advAllowOpenDraft: raw.advAllowOpenDraft === true,
        advBackgroundRepaginate: raw.advBackgroundRepaginate !== false,
        advShowAddinErrors: raw.advShowAddinErrors === true,
        advMailAddress: cleanStr(raw.advMailAddress, ADV_MAIL_ADDRESS_MAX, ""),
        advLayoutScope: pick(raw.advLayoutScope, ADV_DOC_SCOPES, "current"),
        advLayoutSpaceUnderline: raw.advLayoutSpaceUnderline === true,
        advLayoutTableLine: raw.advLayoutTableLine === true,
        advLayoutBalanceSbcs: raw.advLayoutBalanceSbcs === true,
        advLayoutBackslashYen: raw.advLayoutBackslashYen === true,
        advLayoutExactLineCenter: raw.advLayoutExactLineCenter === true,
        advLayoutShiftReturnSpacing: raw.advLayoutShiftReturnSpacing === true,
        advLayoutTrailingSpaceUnderline: raw.advLayoutTrailingSpaceUnderline === true,
        advLayoutLineBreakRules: raw.advLayoutLineBreakRules === true,
        hiddenRibbonTabs: derivedHiddenTabs,
        ribbonTabOrder: derivedTabOrder,
        ribbonConfig,
        customShortcuts,
        hiddenQuickCommands: derivedHiddenQuick,
        quickCommands,
        showQuickToolbar: raw.showQuickToolbar !== false,
        quickToolbarPosition: raw.quickToolbarPosition === "below" ? "below" : "above",
        quickShowLabels: raw.quickShowLabels === true,
        quickLabels: cleanQuickLabels(raw.quickLabels),
        privacyWarnReview: raw.privacyWarnReview === true,
        privacyRemoveOnSave: raw.privacyRemoveOnSave === true,
      };
    } catch {
      const ribbonApi = rc();
      options = { ...DEFAULTS, ribbonConfig: ribbonApi ? ribbonApi.createDefaultConfig() : null, customShortcuts: {} };
    }
    if (!options.ribbonConfig && rc()) {
      options = { ...options, ribbonConfig: rc().createDefaultConfig() };
    }
  }

  function save() {
    try {
      host.localStorage?.setItem(STORAGE_KEY, JSON.stringify(options));
    } catch {
      // A blocked store keeps the choice for this session only.
    }
  }

  // 저장 ▸ 캐시된 파일 삭제(D): removes every browser recovery snapshot and its index (PD-1151).
  function clearCachedRecoveries() {
    const storage = host.localStorage;
    if (!storage) return 0;
    const recovery = host.__CONSORSOFFICE_WORKSPACE_RECOVERY__ || null;
    let removed = 0;
    try {
      if (recovery) {
        const list = recovery.listBrowserRecoveries?.(storage) || [];
        for (const entry of list) {
          if (recovery.removeBrowserRecord?.(storage, entry.id)) removed += 1;
        }
        try { storage.removeItem(recovery.RECOVERY_INDEX_KEY); } catch {}
      }
      const prefix = recovery?.AUTOSAVE_STORAGE_KEY || "consorsoffice.workspace.autosave.v1";
      const keys = [];
      for (let i = 0; i < Number(storage.length || 0); i += 1) {
        const key = storage.key?.(i);
        if (typeof key === "string" && (key === prefix || key.startsWith(prefix + "."))) keys.push(key);
      }
      for (const key of keys) {
        storage.removeItem(key);
        removed += 1;
      }
    } catch {
      // A blocked store keeps whatever it already holds.
    }
    return removed;
  }

  // 문서 도구 설명 (PD-1119): hovering a comment, field or tracked revision shows its description when
  // `가리키면 문서 도구 설명 표시` is on. Only titles the dialog set itself are removed when turned off.
  function tooltipFor(el) {
    const ds = el?.dataset || {};
    if (ds.eoCommentId !== undefined) {
      const author = String(ds.eoInitials || "").trim();
      return author ? `메모: ${author}` : "메모";
    }
    if (ds.eoFieldCode !== undefined) {
      const code = String(ds.eoFieldCode || "").trim();
      return code ? `필드: ${code}` : "필드";
    }
    if (ds.eoRevId !== undefined) {
      const author = String(ds.eoRevAuthor || "").trim();
      return author ? `변경 내용: ${author}` : "변경 내용";
    }
    return "";
  }

  function syncDocTooltips() {
    const doc = host.document;
    const editor = doc?.getElementById?.("doc-editor");
    if (!editor?.querySelectorAll) return;
    const showTips = options.docTooltips;
    for (const el of editor.querySelectorAll("[data-eo-comment-id], [data-eo-field], [data-eo-rev-id]")) {
      if (showTips) {
        const text = tooltipFor(el);
        if (text && el.dataset.eoOwnTooltip !== "1") {
          el.setAttribute?.("title", text);
          el.dataset.eoOwnTooltip = "1";
        }
      } else if (el.dataset.eoOwnTooltip === "1") {
        el.removeAttribute?.("title");
        delete el.dataset.eoOwnTooltip;
      }
    }
  }

  const MAX_INLINE_MARK_OVERLAY = 1500;
  let inlineMarkFrame = 0;

  // 공백(·) 및 사용자 지정 하이픈(¬) 비파괴 시각 오버레이 (PD-1119): 본문 DOM·선택·실행 취소를 건드리지 않고
  // #doc-editor 바깥 형제 레이어에 표시한다.
  function renderInlineMarksOverlay() {
    const doc = host.document;
    const editor = doc?.getElementById?.("doc-editor");
    const container = editor?.parentElement;
    const existing = doc?.getElementById?.("eo-doc-space-marks");
    const wantSpaces = options.showSpaces || editor?.dataset?.showCtrlMarks === "true";
    const wantHyphens = options.showOptionalHyphens || editor?.dataset?.showCtrlMarks === "true";
    if (!doc || !editor || !container || (!wantSpaces && !wantHyphens)) {
      existing?.remove?.();
      return;
    }
    if (typeof doc.createRange !== "function" || typeof container.getBoundingClientRect !== "function") return;
    const hostRect = container.getBoundingClientRect();
    if (!hostRect || hostRect.width <= 0 || hostRect.height <= 0) return;
    const layer = existing || doc.createElement("div");
    layer.id = "eo-doc-space-marks";
    layer.setAttribute("aria-hidden", "true");
    const frag = doc.createDocumentFragment();
    const range = doc.createRange();
    let count = 0;
    const visit = (node) => {
      if (count >= MAX_INLINE_MARK_OVERLAY) return;
      if (node.nodeType === 3) {
        const text = String(node.nodeValue || "");
        for (let i = 0; i < text.length && count < MAX_INLINE_MARK_OVERLAY; i += 1) {
          const ch = text[i];
          const glyph = wantSpaces && ch === " " ? "\u00B7" : wantHyphens && ch === "\u00AD" ? "\u00AC" : "";
          if (!glyph) continue;
          try {
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const rect = range.getClientRects?.()?.[0];
            if (!rect || rect.height <= 0) continue;
            const mark = doc.createElement("span");
            mark.className = "eo-mark-dot";
            mark.textContent = glyph;
            mark.style.left = Math.round((rect.left - hostRect.left) * 10) / 10 + "px";
            mark.style.top = Math.round((rect.top - hostRect.top) * 10) / 10 + "px";
            frag.appendChild(mark);
            count += 1;
          } catch {
            // Detached or non-layout text node in synthetic DOM.
          }
        }
        return;
      }
      if (node.nodeType !== 1 || node.hidden) return;
      for (const child of node.childNodes || []) visit(child);
    };
    visit(editor);
    layer.replaceChildren(frag);
    if (!layer.parentElement) container.appendChild(layer);
  }

  function scheduleInlineMarksOverlay() {
    if (inlineMarkFrame) return;
    const run = () => {
      inlineMarkFrame = 0;
      renderInlineMarksOverlay();
    };
    if (typeof host.requestAnimationFrame === "function") inlineMarkFrame = host.requestAnimationFrame(run);
    else run();
  }

  function installInlineMarksListeners() {
    const doc = host.document;
    if (!doc?.addEventListener) return;
    doc.addEventListener("input", (ev) => {
      if ((options.showSpaces || options.showOptionalHyphens || doc.getElementById?.("doc-editor")?.dataset?.showCtrlMarks === "true")
          && ev?.target?.closest?.("#doc-editor")) {
        scheduleInlineMarksOverlay();
      }
    });
    doc.addEventListener("click", (ev) => {
      if (ev?.target?.closest?.("#btn-toggle-ctrl-marks")) scheduleInlineMarksOverlay();
      const link = ev?.target?.closest?.("#doc-editor a[data-eo-link][href]");
      if (link) {
        const wantsCtrl = options.ctrlClickLink !== false;
        const hasMod = Boolean(ev.ctrlKey || ev.metaKey);
        if (!wantsCtrl || hasMod) {
          const href = String(link.getAttribute?.("href") || "");
          const links = host.__CONSORSOFFICE_DOC_LINK__;
          if (href.startsWith("#")) {
            ev.preventDefault?.();
            links?.followAnchor?.(doc.getElementById?.("doc-editor"), href);
          } else {
            const safe = links?.normalizeUrl?.(href);
            if (safe) {
              ev.preventDefault?.();
              const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
              if (bridge?.isAvailable?.()) void Promise.resolve(bridge.openLink(safe)).catch(() => {});
              else host.open?.(safe, "_blank", "noopener,noreferrer");
            }
          }
        }
      }
    });
    host.addEventListener?.("resize", () => {
      if (options.showSpaces || options.showOptionalHyphens) scheduleInlineMarksOverlay();
    });
  }

  function applyDomOptions() {
    const doc = host.document;
    const root = doc?.documentElement;
    if (root) {
      root.dataset[TAB_MARKS_ATTR] = String(options.tabMarks);
      root.dataset.eoShowSpaces = String(options.showSpaces);
      root.dataset.eoShowHighlight = String(options.showHighlight);
      root.dataset.eoShowPageGap = String(options.showPageGap);
      root.dataset.eoShowHidden = String(options.showHidden);
      root.dataset.eoShowOptionalHyphens = String(options.showOptionalHyphens);
      root.dataset.eoShowAnchors = String(options.showAnchors);
      root.dataset.eoShowOptionalBreaks = String(options.showOptionalBreaks);
      root.dataset.eoDocTooltips = String(options.docTooltips);
      root.dataset.eoLivePreview = String(options.livePreview);
      root.dataset.eoAlwaysUsePersonal = String(options.alwaysUsePersonal);
      root.dataset.eoOfficeBackground = options.officeBackground;
      root.dataset.eoKeepPageColor = String(options.keepPageColor);
      root.dataset.eoDefaultLanguage = options.defaultLanguage;
      root.dataset.eoDisplayLanguages = options.displayLanguages.join(" ");
      root.dataset.eoAuthoringLanguages = options.authoringLanguages.join(" ");
      root.dataset.eoA11yLive = String(options.a11yLiveCheck);
      root.dataset.eoA11ySound = String(options.a11ySound);
      root.dataset.eoA11ySoundScheme = options.a11ySoundScheme;
      root.dataset.eoReduceMotion = String(!options.a11yAnimation);
      root.dataset.eoScreentipShortcuts = String(options.a11yScreenTipShortcuts);
      root.dataset.eoShowStartScreen = String(options.showStartScreen);
      root.dataset.eoExpandHeadings = String(options.a11yExpandHeadings);
      root.dataset[RULER_UNIT_ATTR] = options.rulerUnit;
      root.dataset.eoMiniToolbar = String(options.miniToolbar);
      root.dataset.eoDragEdit = String(options.dragDropEdit);
      root.dataset.eoCtrlClickLink = String(options.ctrlClickLink);
      root.dataset.eoShowBookmarks = String(options.showBookmarks);
      root.dataset.eoShowTextBounds = String(options.showTextBounds);
      root.dataset.eoAdvTypingReplaces = String(options.advTypingReplaces);
      root.dataset.eoAdvSelectWord = String(options.advSelectWord);
      root.dataset.eoAdvDrawingCanvas = String(options.advDrawingCanvas);
      root.dataset.eoAdvSmartParagraph = String(options.advSmartParagraph);
      root.dataset.eoAdvSmartCursor = String(options.advSmartCursor);
      root.dataset.eoAdvOvertypeControl = String(options.advOvertypeControl);
      root.dataset.eoAdvOvertypeMode = String(options.advOvertypeMode);
      root.dataset.eoAdvPromptUpdateStyle = String(options.advPromptUpdateStyle);
      root.dataset.eoAdvStandardListStyle = String(options.advStandardListStyle);
      root.dataset.eoAdvTrackFormatting = String(options.advTrackFormatting);
      root.dataset.eoAdvTrackFormattingErrors = String(options.advTrackFormattingErrors);
      root.dataset.eoAdvUpdateStyleMatch = String(options.advUpdateStyleMatch);
      root.dataset.eoAdvClickAndType = String(options.advClickAndType);
      root.dataset.eoAdvDefaultParagraphStyle = String(options.advDefaultParagraphStyle);
      root.dataset.eoAdvAutoComplete = String(options.advAutoComplete);
      root.dataset.eoAdvNoScreenshotHyperlink = String(options.advNoScreenshotHyperlink);
      root.dataset.eoAdvPasteSameDoc = String(options.advPasteSameDoc);
      root.dataset.eoAdvPasteCrossDoc = String(options.advPasteCrossDoc);
      root.dataset.eoAdvPasteStyleConflict = String(options.advPasteStyleConflict);
      root.dataset.eoAdvPictureFormat = String(options.advPictureFormat);
      root.dataset.eoAdvKeepBullets = String(options.advKeepBullets);
      root.dataset.eoAdvPasteInsertKey = String(options.advPasteInsertKey);
      root.dataset.eoAdvShowPasteOptions = String(options.advShowPasteOptions);
      root.dataset.eoAdvAutoAdjustFormatting = String(options.advAutoAdjustFormatting);
      root.dataset.eoAdvImageScope = String(options.advImageScope);
      root.dataset.eoAdvDiscardEditData = String(options.advDiscardEditData);
      root.dataset.eoAdvNoCompress = String(options.advNoCompress);
      root.dataset.eoAdvImageResolution = String(options.advImageResolution);
      root.dataset.eoAdvChartScope = String(options.advChartScope);
      root.dataset.eoAdvChartProperties = String(options.advChartProperties);
      root.dataset.eoAdvShowBgPrintLayout = String(options.advShowBgPrintLayout);
      root.dataset.eoAdvShowTextWrapped = String(options.advShowTextWrapped);
      root.dataset.eoAdvPicturePlaceholders = String(options.advPicturePlaceholders);
      root.dataset.eoAdvShowDrawings = String(options.advShowDrawings);
      root.dataset.eoAdvShowTextAnimation = String(options.advShowTextAnimation);
      root.dataset.eoAdvShowSmartTags = String(options.advShowSmartTags);
      root.dataset.eoAdvShowCropMarks = String(options.advShowCropMarks);
      root.dataset.eoAdvShowFieldCodes = String(options.advShowFieldCodes);
      root.dataset.eoAdvFieldShading = String(options.advFieldShading);
      root.dataset.eoAdvUseDraftFont = String(options.advUseDraftFont);
      root.dataset.eoAdvDraftFontName = String(options.advDraftFontName);
      root.dataset.eoAdvDraftFontSize = String(options.advDraftFontSize);
      root.dataset.eoAdvPrinterFonts = String(options.advPrinterFonts);
      root.dataset.eoAdvRecentDocs = String(options.advRecentDocs);
      root.dataset.eoAdvQuickRecent = String(options.advQuickRecent);
      root.dataset.eoAdvQuickRecentCount = String(options.advQuickRecentCount);
      root.dataset.eoAdvPinnedFolders = String(options.advPinnedFolders);
      root.dataset.eoAdvStyleAreaWidth = String(options.advStyleAreaWidth);
      root.dataset.eoAdvPixelUnit = String(options.advPixelUnit);
      root.dataset.eoAdvHScrollbar = String(options.advHScrollbar);
      root.dataset.eoAdvVScrollbar = String(options.advVScrollbar);
      root.dataset.eoAdvVRuler = String(options.advVRuler);
      root.dataset.eoAdvOptimizeCharPosition = String(options.advOptimizeCharPosition);
      root.dataset.eoAdvDisableHwAccel = String(options.advDisableHwAccel);
      root.dataset.eoAdvDragUpdate = String(options.advDragUpdate);
      root.dataset.eoAdvSubpixel = String(options.advSubpixel);
      root.dataset.eoAdvPrintDraft = String(options.advPrintDraft);
      root.dataset.eoAdvPrintBackground = String(options.advPrintBackground);
      root.dataset.eoAdvPrintReverse = String(options.advPrintReverse);
      root.dataset.eoAdvPrintXmlTags = String(options.advPrintXmlTags);
      root.dataset.eoAdvPrintFieldCodes = String(options.advPrintFieldCodes);
      root.dataset.eoAdvPrintUpdateTracked = String(options.advPrintUpdateTracked);
      root.dataset.eoAdvPrintFrontDuplex = String(options.advPrintFrontDuplex);
      root.dataset.eoAdvPrintBackDuplex = String(options.advPrintBackDuplex);
      root.dataset.eoAdvScalePaper = String(options.advScalePaper);
      root.dataset.eoAdvDefaultTray = String(options.advDefaultTray);
      root.dataset.eoAdvPrintDocScope = String(options.advPrintDocScope);
      root.dataset.eoAdvPrintPostscript = String(options.advPrintPostscript);
      root.dataset.eoAdvPrintFormData = String(options.advPrintFormData);
      root.dataset.eoAdvConfirmSaveTemplate = String(options.advConfirmSaveTemplate);
      root.dataset.eoAdvAlwaysBackup = String(options.advAlwaysBackup);
      root.dataset.eoAdvRemoteCopyUpdate = String(options.advRemoteCopyUpdate);
      root.dataset.eoAdvBackgroundSave = String(options.advBackgroundSave);
      root.dataset.eoAdvFidelityScope = String(options.advFidelityScope);
      root.dataset.eoAdvSaveFormText = String(options.advSaveFormText);
      root.dataset.eoAdvIncludeLanguage = String(options.advIncludeLanguage);
      root.dataset.eoAdvConfirmFormatConvert = String(options.advConfirmFormatConvert);
      root.dataset.eoAdvUpdateLinksOpen = String(options.advUpdateLinksOpen);
      root.dataset.eoAdvAllowOpenDraft = String(options.advAllowOpenDraft);
      root.dataset.eoAdvBackgroundRepaginate = String(options.advBackgroundRepaginate);
      root.dataset.eoAdvShowAddinErrors = String(options.advShowAddinErrors);
      root.dataset.eoAdvMailAddress = String(options.advMailAddress);
      root.dataset.eoAdvLayoutScope = String(options.advLayoutScope);
      root.dataset.eoAdvLayoutSpaceUnderline = String(options.advLayoutSpaceUnderline);
      root.dataset.eoAdvLayoutTableLine = String(options.advLayoutTableLine);
      root.dataset.eoAdvLayoutBalanceSbcs = String(options.advLayoutBalanceSbcs);
      root.dataset.eoAdvLayoutBackslashYen = String(options.advLayoutBackslashYen);
      root.dataset.eoAdvLayoutExactLineCenter = String(options.advLayoutExactLineCenter);
      root.dataset.eoAdvLayoutShiftReturnSpacing = String(options.advLayoutShiftReturnSpacing);
      root.dataset.eoAdvLayoutTrailingSpaceUnderline = String(options.advLayoutTrailingSpaceUnderline);
      root.dataset.eoAdvLayoutLineBreakRules = String(options.advLayoutLineBreakRules);
      root.dataset.eoQuickToolbarPosition = options.quickToolbarPosition === "below" ? "below" : "above";
      root.dataset.eoQuickShowLabels = String(options.quickShowLabels === true);
      root.dataset.eoDefaultSaveFormat = options.defaultSaveFormat;
      root.dataset.eoAutoRecoverMinutes = String(options.autoRecoverMinutes);
      root.dataset.eoAutoRecoverEnabled = String(options.autoRecoverEnabled);
      root.dataset.eoAutoSaveCloud = String(options.autoSaveCloud);
      root.dataset.eoKeepRecoveredVersion = String(options.keepRecoveredVersion);
      root.dataset.eoBackstageOffOnShortcut = String(options.backstageOffOnShortcut);
      root.dataset.eoShowAdditionalSaveLocations = String(options.showAdditionalSaveLocations);
      root.dataset.eoDefaultSaveToComputer = String(options.defaultSaveToComputer);
      root.dataset.eoSharePrecisionDoc = options.sharePrecisionDoc;
      root.dataset.eoEmbedFonts = String(options.embedFonts);
      root.dataset.eoEmbedFontsUsedOnly = String(options.embedFontsUsedOnly);
      root.dataset.eoEmbedFontsExcludeSystem = String(options.embedFontsExcludeSystem);
      root.dataset.eoCacheDays = String(options.cacheDays);
      root.dataset.eoCacheDeleteOnClose = String(options.cacheDeleteOnClose);
    }
    if (options.a11yExpandHeadings) {
      const editor = doc?.getElementById?.("doc-editor");
      if (editor?.querySelectorAll) {
        for (const el of editor.querySelectorAll("[data-eo-collapsed]")) delete el.dataset.eoCollapsed;
      }
    }
    syncDocTooltips();
    scheduleInlineMarksOverlay();
    if (doc?.dispatchEvent) {
      const ev = typeof host.CustomEvent === "function"
        ? new host.CustomEvent("eo-doc-options-change")
        : { type: "eo-doc-options-change" };
      doc.dispatchEvent(ev);
    }
  }

  // A dynamically added comment, field or revision gets its description the first time it is hovered.
  function installDocTooltips() {
    const doc = host.document;
    if (!doc?.addEventListener) return;
    doc.addEventListener("mouseover", (ev) => {
      if (!options.docTooltips) return;
      const target = ev?.target?.closest?.("[data-eo-comment-id], [data-eo-field], [data-eo-rev-id]");
      if (!target || target.dataset.eoOwnTooltip === "1") return;
      const text = tooltipFor(target);
      if (text) {
        target.setAttribute?.("title", text);
        target.dataset.eoOwnTooltip = "1";
      }
    });
  }

  const FRACTION_GLOBAL_RULES = [
    [/(?<![0-9/])1\/2(?![0-9/])/g, "\u00BD"],
    [/(?<![0-9/])1\/4(?![0-9/])/g, "\u00BC"],
    [/(?<![0-9/])3\/4(?![0-9/])/g, "\u00BE"],
  ];
  const WEEKDAY_NAMES = Object.freeze({
    monday: "Monday", tuesday: "Tuesday", wednesday: "Wednesday", thursday: "Thursday",
    friday: "Friday", saturday: "Saturday", sunday: "Sunday",
  });
  const ORDINAL_SUFFIX = Object.freeze({ st: "\u02E2\u1D57", nd: "\u207F\u1D48", rd: "\u02B3\u1D48", th: "\u1D57\u02B0" });

  function applyReplacementPairs(out, atCaret) {
    if (!options.autoCorrectReplaceList) return out;
    const pairs = Array.isArray(options.autoCorrectReplacements) ? options.autoCorrectReplacements : [];
    let value = out;
    for (const pair of pairs) {
      if (!pair || typeof pair.from !== "string" || !pair.from || typeof pair.to !== "string") continue;
      if (atCaret) {
        if (value.endsWith(pair.from)) return value.slice(0, -pair.from.length) + pair.to;
      } else {
        value = value.split(pair.from).join(pair.to);
      }
    }
    return value;
  }

  function applyWordCaseRules(out, atCaret) {
    let value = out;
    if (options.autoCorrectTwoCaps) {
      value = value.replace(/\b([A-Z])([A-Z])(?=[a-z])/g, (_, first, second) => first + second.toLowerCase());
    }
    if (options.autoCorrectCapsLock) {
      value = value.replace(/\b([a-z])([A-Z]{2,})\b/g, (_, first, rest) => first.toUpperCase() + rest.toLowerCase());
    }
    if (options.autoCorrectWeekdays) {
      if (atCaret) {
        value = value.replace(/([A-Za-z]+)$/, (word) => WEEKDAY_NAMES[word.toLowerCase()] || word);
      } else {
        value = value.replace(/\b[A-Za-z]+\b/g, (word) => WEEKDAY_NAMES[word.toLowerCase()] || word);
      }
    }
    return value;
  }

  function applyOrdinalAndDash(out, atCaret) {
    let value = out;
    if (options.autoCorrectOrdinals) {
      const ordinal = atCaret ? /\b([0-9]+)(st|nd|rd|th)$/i : /\b([0-9]+)(st|nd|rd|th)\b/gi;
      value = value.replace(ordinal, (_, num, suffix) => num + (ORDINAL_SUFFIX[suffix.toLowerCase()] || suffix));
    }
    if (options.autoCorrectDashes) {
      value = atCaret
        ? value.replace(/(?<![<\w])--$/, "\u2014")
        : value.replace(/(?<![<\w])--(?![>\w])/g, "\u2014");
    }
    return value;
  }

  function autoCorrectText(text) {
    if (typeof text !== "string") return "";
    let out = text;
    if (options.autoCorrectArrows) {
      out = out.replace(/-->/g, "\u2192").replace(/<--/g, "\u2190");
      for (const [re, replacement] of FRACTION_GLOBAL_RULES) out = out.replace(re, replacement);
    }
    if (options.autoCorrectQuotes) {
      out = out
        .replace(/(^|[\s(])"([^\s"\n][^"\n]*)"$/gm, "$1\u201C$2\u201D")
        .replace(/(^|[\s(])"([^\s"\n][^"\n]*)"/g, "$1\u201C$2\u201D")
        .replace(/(^|[\s(])'([^\s'\n][^'\n]*)$/gm, "$1\u2018$2\u2019")
        .replace(/(^|[\s(])'([^\s'\n][^'\n]*)'/g, "$1\u2018$2\u2019");
    }
    if (options.autoCorrectCap) {
      out = out.replace(/(^|[.!?]\s+|\n\s*)([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
    }
    out = applyWordCaseRules(out, false);
    out = applyOrdinalAndDash(out, false);
    out = applyReplacementPairs(out, false);
    return out;
  }

  function autoCorrectAtCaret(prefix, atNodeStart = true, context = {}) {
    if (typeof prefix !== "string") return "";
    let out = prefix;
    if (options.autoCorrectArrows) {
      out = out.replace(/(?:-->|<--)$/, (tok) => (tok === "-->" ? "\u2192" : "\u2190"));
      out = out.replace(/(?<![0-9/])(?:1\/2|1\/4|3\/4)$/, (tok) =>
        tok === "1/2" ? "\u00BD" : tok === "1/4" ? "\u00BC" : "\u00BE"
      );
    }
    if (options.autoCorrectQuotes) {
      const dqRe = atNodeStart ? /(^|[\s(])"([^\s"\n][^"\n]*)"$/ : /([\s(])"([^\s"\n][^"\n]*)"$/;
      const sqRe = atNodeStart ? /(^|[\s(])'([^\s'\n][^'\n]*)$/ : /([\s(])'([^\s'\n][^'\n]*)$/;
      out = out.replace(dqRe, "$1\u201C$2\u201D").replace(sqRe, "$1\u2018$2\u2019");
    }
    if (options.autoCorrectCap) {
      const capRe = atNodeStart ? /(^|[.!?]\s+|\n\s*)([a-z])$/ : /([.!?]\s+|\n\s*)([a-z])$/;
      out = out.replace(capRe, (_, pre, ch) => pre + ch.toUpperCase());
    }
    if (options.autoCorrectTableCaps && context?.inTable && atNodeStart) {
      out = out.replace(/^([a-z])/, (_, ch) => ch.toUpperCase());
    }
    out = applyWordCaseRules(out, true);
    out = applyOrdinalAndDash(out, true);
    out = applyReplacementPairs(out, true);
    return out;
  }

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;

    // Draft lists for Ribbon tab order/visibility and 2-column QAT customizer while the dialog is open.
    let draftRibbonOrder = [...RIBBON_TABS];
    let draftHiddenTabs = new Set();
    let selectedRibbonKey = RIBBON_TABS[0];

    // Draft state for full Customize Ribbon tree, command picker, keyboard shortcuts, and 2-column QAT (PD-1143).
    const makeDefaultRibbonDraft = () => (rc() ? rc().createDefaultConfig() : {
      tabs: RIBBON_TAB_DEFS.map(([id, label]) => ({ id, builtin: true, kind: "main", label, visible: true, groups: [] })),
    });
    let draftRibbonConfig = makeDefaultRibbonDraft();
    let draftCmdFilter = "popular";
    let draftTabFilter = "main";
    let selectedCmdId = "";
    let selectedTreeNode = { type: "tab", tabId: RIBBON_TABS[0], groupId: "", cmdEntryId: "" };
    const expandedTabs = new Set(["home"]);
    const expandedGroups = new Set();
    let draftShortcuts = {};
    let idSeq = 1;
    const nextCustomId = (prefix) => `${prefix}-${Date.now().toString(36)}-${idSeq++}`;

    let draftQuickActive = [...DEFAULT_QUICK_COMMANDS];
    let draftQuickFilter = "popular";
    let draftQuickLabels = {};
    let selectedQuickAvail = ALL_QUICK_COMMANDS[0];
    let selectedQuickActive = DEFAULT_QUICK_COMMANDS[0];
    let quickModifyKey = "";

    const tabs = Array.from(document.querySelectorAll("#doc-options-dialog .dialog-tab"));
    const panels = Array.from(document.querySelectorAll("#doc-options-dialog [data-opt-panel]"));
    const syncSaveEmbedFonts = () => {
      const on = Boolean(document.getElementById("doc-opt-save-embed-fonts")?.checked);
      for (const id of ["doc-opt-save-embed-used", "doc-opt-save-embed-no-system"]) {
        const el = document.getElementById(id);
        if (el) el.disabled = !on;
      }
    };
    document.getElementById("doc-opt-save-embed-fonts")?.addEventListener("change", syncSaveEmbedFonts);
    document.getElementById("btn-doc-opt-save-cache-delete")?.addEventListener("click", () => { clearCachedRecoveries(); });
    const closeRibbonMenus = () => {
      for (const [btnId, menuId] of [
        ["btn-doc-opt-ribbon-reset", "doc-opt-ribbon-reset-menu"],
        ["btn-doc-opt-ribbon-io", "doc-opt-ribbon-io-menu"],
        ["btn-doc-opt-quick-reset", "doc-opt-quick-reset-menu"],
        ["btn-doc-opt-quick-io", "doc-opt-quick-io-menu"],
      ]) {
        const b = document.getElementById(btnId);
        const m = document.getElementById(menuId);
        if (m) m.hidden = true;
        if (b) b.setAttribute("aria-expanded", "false");
      }
    };
    const activateTab = (tabName) => {
      closeRibbonMenus();
      for (const tab of tabs) {
        const on = tab.dataset.optTab === tabName;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.tabIndex = on ? 0 : -1;
      }
      for (const panel of panels) panel.hidden = panel.dataset.optPanel !== tabName;
    };
    tabs.forEach((tab, idx) => {
      tab.addEventListener("click", () => activateTab(tab.dataset.optTab || "general"));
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
        activateTab(next.dataset.optTab || "general");
        next.focus?.();
      });
    });

    // PD-1150: 언어 교정 탭 ▸ 자동 고침 옵션 대화상자(자동 고침 · 입력할 때 자동 서식).
    let draftReplacements = (options.autoCorrectReplacements || []).map((pair) => ({ ...pair }));
    let selectedReplacement = 0;
    let acSnapshot = null;
    let acOkPressed = false;
    const acCheck = (id, label, checked = false) =>
      acEl("div", { class: "dialog-row" },
        acEl("label", { class: "dialog-checkbox" },
          acEl("input", { id, type: "checkbox", checked }), acEl("span", { text: label })));
    function acEl(tag, attrs = {}, ...children) {
      const node = document.createElement(tag);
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
        else if (typeof child === "string") node.appendChild(document.createTextNode(child));
        else node.appendChild(child);
      };
      children.forEach(add);
      return node;
    }
    const AC_CHECK_IDS = [
      "doc-opt-ac-show-button", "doc-opt-ac-two-caps", "doc-opt-ac-cap", "doc-opt-ac-table-caps",
      "doc-opt-ac-weekdays", "doc-opt-ac-capslock", "doc-opt-ac-korean-english", "doc-opt-ac-list",
      "doc-opt-ac-quotes", "doc-opt-ac-arrows", "doc-opt-ac-ordinals", "doc-opt-ac-dashes",
    ];
    const ensureAutoCorrectDialog = () => {
      let dlg = document.getElementById("doc-opt-autocorrect-dialog");
      if (dlg) return dlg;
      dlg = acEl("dialog", { id: "doc-opt-autocorrect-dialog", class: "tool-dialog", "aria-labelledby": "doc-opt-ac-title" });
      const wrap = acEl("div", { class: "dialog-wrap" });
      const title = acEl("div", { class: "dialog-title" },
        acEl("span", { id: "doc-opt-ac-title", text: "자동 고침" }),
        acEl("button", { type: "button", class: "dialog-close", "data-dialog-close": true, "aria-label": "닫기", text: "×" }));
      const tabBar = acEl("div", { class: "dialog-tabs", role: "tablist", "aria-label": "자동 고침" },
        acEl("button", { type: "button", class: "dialog-tab active", role: "tab", "aria-selected": "true", "data-ac-tab": "autocorrect", text: "자동 고침" }),
        acEl("button", { type: "button", class: "dialog-tab", role: "tab", "aria-selected": "false", "data-ac-tab": "autoformat", text: "입력할 때 자동 서식" }));
      const quickTab = acEl("div", { class: "dialog-body", role: "tabpanel", "aria-label": "자동 고침", "data-ac-panel": "autocorrect" },
        acCheck("doc-opt-ac-show-button", "자동 고침 옵션 단추 표시(H)", true),
        acCheck("doc-opt-ac-two-caps", "처음 두 문자가 대문자인 경우 고침[TH → The](O)", true),
        acCheck("doc-opt-ac-cap", "문장의 첫 글자를 대문자로[the → The](S)", false),
        acCheck("doc-opt-ac-table-caps", "표의 셀에 있는 첫 글자를 대문자로(C)", true),
        acCheck("doc-opt-ac-weekdays", "요일을 대문자로[monday → Monday](N)", true),
        acCheck("doc-opt-ac-capslock", "<Caps Lock> 키 사용 오류 고침(L)", true),
        acCheck("doc-opt-ac-korean-english", "한/영 자동 고침(K)", true),
        acCheck("doc-opt-ac-list", "다음 목록에 있는 내용대로 자동으로 바꾸기(T)", true),
        acEl("div", { class: "dialog-row" },
          acEl("label", { class: "dialog-label", for: "doc-opt-ac-replace-from", text: "입력(R):" }),
          acEl("input", { id: "doc-opt-ac-replace-from", class: "dialog-input", type: "text", maxlength: "32", autocomplete: "off" })),
        acEl("div", { class: "dialog-row" },
          acEl("label", { class: "dialog-label", for: "doc-opt-ac-replace-to", text: "결과(W):" }),
          acEl("input", { id: "doc-opt-ac-replace-to", class: "dialog-input", type: "text", maxlength: "32", autocomplete: "off" })),
        acEl("div", { class: "dialog-row" },
          acEl("label", { class: "dialog-checkbox" }, acEl("input", { type: "radio", name: "doc-opt-ac-replace-mode", id: "doc-opt-ac-replace-text", value: "text", checked: true }), acEl("span", { text: "텍스트만(P)" })),
          acEl("label", { class: "dialog-checkbox" }, acEl("input", { type: "radio", name: "doc-opt-ac-replace-mode", id: "doc-opt-ac-replace-format", value: "format" }), acEl("span", { text: "서식 포함(F)" }))),
        acEl("div", { id: "doc-opt-ac-replace-list", class: "dialog-list", role: "listbox", "aria-label": "자동 고침 목록", tabindex: "0" }),
        acEl("div", { class: "dialog-row" },
          acEl("button", { type: "button", id: "btn-doc-opt-ac-add", class: "dialog-btn", text: "추가(A)" }),
          acEl("button", { type: "button", id: "btn-doc-opt-ac-remove", class: "dialog-btn", text: "삭제(D)" })));
      const formatTab = acEl("div", { class: "dialog-body", role: "tabpanel", "aria-label": "입력할 때 자동 서식", "data-ac-panel": "autoformat", hidden: true },
        acEl("fieldset", { class: "dialog-group" },
          acEl("legend", { text: "입력할 때 자동으로 바꾸기" }),
          acCheck("doc-opt-ac-quotes", '"곧은 따옴표"를 “둥근 따옴표”로', false),
          acCheck("doc-opt-ac-arrows", "분수 기호 사용", false),
          acCheck("doc-opt-ac-ordinals", "서수(1st)에 위 첨자 적용", true),
          acCheck("doc-opt-ac-dashes", "하이픈(-)을 대시(—)로", true)));
      const footer = acEl("div", { class: "dialog-footer" },
        acEl("button", { type: "button", class: "dialog-btn", "data-dialog-close": true, text: "취소" }),
        acEl("button", { type: "button", id: "btn-doc-opt-ac-ok", class: "dialog-btn dialog-btn-primary", text: "확인" }));
      for (const child of [title, tabBar, quickTab, formatTab, footer]) wrap.appendChild(child);
      dlg.appendChild(wrap);
      document.body.appendChild(dlg);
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
      const snapshotAc = () => ({
        checked: Object.fromEntries(AC_CHECK_IDS.map((id) => [id, Boolean(document.getElementById(id)?.checked)])),
        replacements: draftReplacements.map((pair) => ({ ...pair })),
      });
      const restoreAc = () => {
        if (!acSnapshot) return;
        for (const id of AC_CHECK_IDS) {
          const el = document.getElementById(id);
          if (el) el.checked = Boolean(acSnapshot.checked[id]);
        }
        draftReplacements = acSnapshot.replacements.map((pair) => ({ ...pair }));
        selectedReplacement = 0;
        renderReplacementList();
      };
      const closeAc = (ok) => {
        acOkPressed = ok;
        kit.closeDialog("doc-opt-autocorrect-dialog");
        if (!ok) restoreAc();
      };
      for (const closer of dlg.querySelectorAll("[data-dialog-close]")) closer.addEventListener("click", () => closeAc(false));
      document.getElementById("btn-doc-opt-ac-ok")?.addEventListener("click", () => closeAc(true));
      dlg.addEventListener("close", () => { if (!acOkPressed) restoreAc(); acOkPressed = false; });
      document.getElementById("btn-doc-opt-ac-add")?.addEventListener("click", () => {
        const from = cleanStr(document.getElementById("doc-opt-ac-replace-from")?.value || "", 32, "");
        const toRaw = String(document.getElementById("doc-opt-ac-replace-to")?.value || "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
        if (!from || !toRaw || [...toRaw].length > 32 || draftReplacements.some((pair) => pair.from === from)) return;
        draftReplacements.push({ from, to: toRaw });
        selectedReplacement = draftReplacements.length - 1;
        renderReplacementList();
      });
      document.getElementById("btn-doc-opt-ac-remove")?.addEventListener("click", () => {
        if (selectedReplacement < 0 || selectedReplacement >= draftReplacements.length) return;
        draftReplacements.splice(selectedReplacement, 1);
        selectedReplacement = Math.max(0, Math.min(selectedReplacement, draftReplacements.length - 1));
        renderReplacementList();
      });
      const openAutoCorrectDialog = () => {
        acSnapshot = snapshotAc();
        acOkPressed = false;
        activateAcTab("autocorrect");
        renderReplacementList();
        kit.openDialog("doc-opt-autocorrect-dialog");
      };
      dlg.__eoOpenAutoCorrect = openAutoCorrectDialog;
      return dlg;
    };
    const renderReplacementList = () => {
      const list = document.getElementById("doc-opt-ac-replace-list");
      if (!list) return;
      list.replaceChildren();
      draftReplacements.forEach((pair, index) => {
        const row = acEl("div", {
          class: "doc-opt-ac-replace-item" + (index === selectedReplacement ? " active" : ""),
          role: "option", "aria-selected": index === selectedReplacement ? "true" : "false",
          text: pair.from + "  →  " + pair.to,
        });
        row.addEventListener("click", () => {
          selectedReplacement = index;
          renderReplacementList();
        });
        list.appendChild(row);
      });
      const removeBtn = document.getElementById("btn-doc-opt-ac-remove");
      if (removeBtn) removeBtn.disabled = draftReplacements.length === 0;
    };
    const openAutoCorrectOptions = () => {
      const dlg = ensureAutoCorrectDialog();
      dlg.__eoOpenAutoCorrect?.();
    };

    const setRibbonStatus = (msg) => {
      const el = document.getElementById("doc-opt-ribbon-status");
      if (el) el.textContent = msg || "";
    };
    const setQuickStatus = (msg) => {
      const el = document.getElementById("doc-opt-quick-status");
      if (el) el.textContent = msg || "";
    };

    const visibleDraftTabs = () => {
      const all = draftRibbonConfig.tabs || [];
      if (draftTabFilter === "all") return all;
      if (draftTabFilter === "tool") return all.filter((t) => t.kind === "tool");
      return all.filter((t) => t.kind !== "tool");
    };

    const resolveSelection = () => {
      const shownTabs = visibleDraftTabs();
      let tabObj = shownTabs.find((t) => t.id === selectedTreeNode.tabId) || shownTabs[0] || null;
      if (!tabObj) return { type: "none", tab: null, group: null, cmd: null };
      if (selectedTreeNode.type === "tab") return { type: "tab", tab: tabObj, group: null, cmd: null };
      const groupObj = (tabObj.groups || []).find((g) => g.id === selectedTreeNode.groupId) || null;
      if (!groupObj) {
        selectedTreeNode = { type: "tab", tabId: tabObj.id, groupId: "", cmdEntryId: "" };
        return { type: "tab", tab: tabObj, group: null, cmd: null };
      }
      if (selectedTreeNode.type === "group") return { type: "group", tab: tabObj, group: groupObj, cmd: null };
      if (!groupObj.builtin) {
        const cmdObj = (groupObj.commands || []).find((c) => c.id === selectedTreeNode.cmdEntryId) || null;
        if (cmdObj) return { type: "command", tab: tabObj, group: groupObj, cmd: cmdObj };
      }
      selectedTreeNode = { type: "group", tabId: tabObj.id, groupId: groupObj.id, cmdEntryId: "" };
      return { type: "group", tab: tabObj, group: groupObj, cmd: null };
    };

    const syncRibbonControls = () => {
      const sel = resolveSelection();
      const shownTabs = visibleDraftTabs();
      const addBtn = document.getElementById("btn-doc-opt-ribbon-add");
      const remBtn = document.getElementById("btn-doc-opt-ribbon-remove");
      const upBtn = document.getElementById("btn-doc-opt-ribbon-up");
      const dnBtn = document.getElementById("btn-doc-opt-ribbon-down");
      const newGroupBtn = document.getElementById("btn-doc-opt-ribbon-new-group");
      const renameBtn = document.getElementById("btn-doc-opt-ribbon-rename");
      const resetTabBtn = document.getElementById("btn-doc-opt-ribbon-reset-tab");

      const canAddTarget = Boolean(
        selectedCmdId && (
          (sel.type === "group" && sel.group && !sel.group.builtin)
          || (sel.type === "command" && sel.group && !sel.group.builtin)
          || (sel.type === "tab" && sel.tab && !sel.tab.builtin && (sel.tab.groups || []).some((g) => !g.builtin))
        ),
      );
      if (addBtn) addBtn.disabled = !canAddTarget;
      const canRemove = Boolean(
        (sel.type === "tab" && sel.tab && !sel.tab.builtin)
        || (sel.type === "group" && sel.group)
        || (sel.type === "command" && sel.group && !sel.group.builtin && sel.cmd),
      );
      if (remBtn) remBtn.disabled = !canRemove;

      let canUp = false;
      let canDn = false;
      if (sel.type === "tab" && sel.tab) {
        const siblings = shownTabs.filter((t) => t.kind === sel.tab.kind);
        const idx = siblings.indexOf(sel.tab);
        canUp = idx > 0;
        canDn = idx >= 0 && idx < siblings.length - 1;
      } else if (sel.type === "group" && sel.tab && sel.group) {
        const idx = sel.tab.groups.indexOf(sel.group);
        canUp = idx > 0;
        canDn = idx >= 0 && idx < sel.tab.groups.length - 1;
      } else if (sel.type === "command" && sel.group && !sel.group.builtin && sel.cmd) {
        const idx = sel.group.commands.indexOf(sel.cmd);
        canUp = idx > 0;
        canDn = idx >= 0 && idx < sel.group.commands.length - 1;
      }
      if (upBtn) upBtn.disabled = !canUp;
      if (dnBtn) dnBtn.disabled = !canDn;
      if (newGroupBtn) newGroupBtn.disabled = !sel.tab;
      if (renameBtn) renameBtn.disabled = sel.type === "none" || (sel.type === "command" && (!sel.group || sel.group.builtin));
      if (resetTabBtn) resetTabBtn.disabled = !(sel.tab && sel.tab.builtin);
    };

    const renderRibbonCommands = () => {
      const listBox = document.getElementById("doc-opt-ribbon-cmd-list");
      if (!listBox) return;
      const ribbonApi = rc();
      const cmds = ribbonApi ? ribbonApi.filterCommands(draftCmdFilter, draftRibbonConfig) : [];
      if (cmds.length > 0 && !cmds.some((c) => c.id === selectedCmdId)) selectedCmdId = cmds[0].id;
      if (cmds.length === 0) selectedCmdId = "";
      listBox.replaceChildren();
      for (const c of cmds) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "doc-opt-qat-item" + (c.id === selectedCmdId ? " active" : "");
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", c.id === selectedCmdId ? "true" : "false");
        item.dataset.ribbonCmdId = c.id;
        const glyph = document.createElement("span");
        glyph.className = "doc-opt-cmd-glyph";
        glyph.dataset.icon = c.icon || "file-plus";
        glyph.setAttribute("aria-hidden", "true");
        const text = document.createElement("span");
        text.className = "doc-opt-ribbon-node-text";
        text.textContent = c.label;
        item.appendChild(glyph);
        item.appendChild(text);
        item.addEventListener("click", () => {
          selectedCmdId = c.id;
          for (const node of listBox.querySelectorAll("[data-ribbon-cmd-id]")) {
            const on = node.dataset.ribbonCmdId === selectedCmdId;
            node.classList.toggle("active", on);
            node.setAttribute("aria-selected", on ? "true" : "false");
          }
          syncRibbonControls();
        });
        item.addEventListener("dblclick", () => {
          selectedCmdId = c.id;
          addSelectedRibbonCommand();
        });
        listBox.appendChild(item);
      }
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, listBox);
      syncRibbonControls();
    };

    const syncDraftVisibilityFromDom = () => {
      const box = document.getElementById("doc-opt-ribbon-tabs");
      if (!box) return;
      for (const cb of box.querySelectorAll("[data-ribbon-tab-key]")) {
        const key = cb.getAttribute("data-ribbon-tab-key");
        const tabObj = (draftRibbonConfig.tabs || []).find((t) => t.id === key);
        if (tabObj) tabObj.visible = Boolean(cb.checked);
      }
    };

    const renderRibbonTree = () => {
      const box = document.getElementById("doc-opt-ribbon-tabs");
      if (!box) return;
      const ribbonApi = rc();
      const shownTabs = visibleDraftTabs();
      box.setAttribute("aria-label", draftTabFilter === "all" ? "모든 탭" : draftTabFilter === "tool" ? "도구 탭" : "기본 탭");
      if (shownTabs.length > 0 && !shownTabs.some((t) => t.id === selectedTreeNode.tabId)) {
        selectedTreeNode = { type: "tab", tabId: shownTabs[0].id, groupId: "", cmdEntryId: "" };
      }
      box.replaceChildren();

      const makeExpButton = (expanded, ariaLabel, onToggle) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "doc-opt-ribbon-exp";
        btn.setAttribute("aria-label", ariaLabel);
        btn.setAttribute("aria-expanded", expanded ? "true" : "false");
        btn.dataset.icon = expanded ? "chevron-down" : "chevron-right";
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          onToggle();
        });
        return btn;
      };

      const makeExpSpacer = () => {
        const sp = document.createElement("span");
        sp.className = "doc-opt-ribbon-exp-spacer";
        sp.setAttribute("aria-hidden", "true");
        return sp;
      };

      for (const tabObj of shownTabs) {
        const tabSelected = selectedTreeNode.type === "tab" && selectedTreeNode.tabId === tabObj.id;
        const tabExpanded = expandedTabs.has(tabObj.id);
        const tabRow = document.createElement("div");
        tabRow.className = "doc-opt-ribbon-row" + (tabSelected ? " active" : "");
        tabRow.setAttribute("role", "treeitem");
        tabRow.setAttribute("aria-level", "1");
        tabRow.setAttribute("aria-selected", tabSelected ? "true" : "false");
        tabRow.setAttribute("aria-expanded", tabExpanded ? "true" : "false");
        tabRow.dataset.ribbonOrderKey = tabObj.id;
        tabRow.dataset.ribbonNodeType = "tab";

        if ((tabObj.groups || []).length > 0) {
          tabRow.appendChild(makeExpButton(tabExpanded, `${tabObj.label} 펼치기`, () => {
            syncDraftVisibilityFromDom();
            if (expandedTabs.has(tabObj.id)) expandedTabs.delete(tabObj.id);
            else expandedTabs.add(tabObj.id);
            renderRibbonTree();
          }));
        } else {
          tabRow.appendChild(makeExpSpacer());
        }

        const label = document.createElement("label");
        label.className = "doc-opt-ribbon-check";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.setAttribute("type", "checkbox");
        cb.setAttribute("data-ribbon-tab-key", tabObj.id);
        cb.checked = tabObj.visible !== false;
        cb.addEventListener("click", (ev) => ev.stopPropagation());
        cb.addEventListener("change", () => {
          tabObj.visible = Boolean(cb.checked);
        });
        const span = document.createElement("span");
        span.className = "doc-opt-ribbon-node-text";
        span.textContent = tabObj.builtin ? tabObj.label : `${tabObj.label} (사용자 지정)`;
        label.appendChild(cb);
        label.appendChild(span);
        tabRow.appendChild(label);
        tabRow.addEventListener("click", () => {
          syncDraftVisibilityFromDom();
          selectedTreeNode = { type: "tab", tabId: tabObj.id, groupId: "", cmdEntryId: "" };
          renderRibbonTree();
        });
        box.appendChild(tabRow);

        if (!tabExpanded) continue;
        for (const groupObj of tabObj.groups || []) {
          const groupSelected = selectedTreeNode.type === "group" && selectedTreeNode.tabId === tabObj.id && selectedTreeNode.groupId === groupObj.id;
          const groupExpanded = expandedGroups.has(groupObj.id);
          const groupCmds = groupObj.builtin
            ? (ribbonApi ? ribbonApi.builtinGroupCommands(tabObj.id, groupObj.builtinKey) : [])
            : (groupObj.commands || []);

          const groupRow = document.createElement("div");
          groupRow.className = "doc-opt-ribbon-row doc-opt-ribbon-level-1" + (groupSelected ? " active" : "");
          groupRow.setAttribute("role", "treeitem");
          groupRow.setAttribute("aria-level", "2");
          groupRow.setAttribute("aria-selected", groupSelected ? "true" : "false");
          if (groupCmds.length > 0) groupRow.setAttribute("aria-expanded", groupExpanded ? "true" : "false");
          groupRow.dataset.ribbonNodeType = "group";
          groupRow.dataset.ribbonTabId = tabObj.id;
          groupRow.dataset.ribbonGroupId = groupObj.id;

          if (groupCmds.length > 0) {
            groupRow.appendChild(makeExpButton(groupExpanded, `${groupObj.label} 펼치기`, () => {
              syncDraftVisibilityFromDom();
              if (expandedGroups.has(groupObj.id)) expandedGroups.delete(groupObj.id);
              else expandedGroups.add(groupObj.id);
              renderRibbonTree();
            }));
          } else {
            groupRow.appendChild(makeExpSpacer());
          }
          if (!groupObj.builtin && groupObj.icon) {
            const gIcon = document.createElement("span");
            gIcon.className = "doc-opt-cmd-glyph";
            gIcon.dataset.icon = groupObj.icon;
            gIcon.setAttribute("aria-hidden", "true");
            groupRow.appendChild(gIcon);
          }
          const gText = document.createElement("span");
          gText.className = "doc-opt-ribbon-node-text";
          gText.textContent = groupObj.builtin ? groupObj.label : `${groupObj.label} (사용자 지정)`;
          groupRow.appendChild(gText);
          groupRow.addEventListener("click", () => {
            syncDraftVisibilityFromDom();
            selectedTreeNode = { type: "group", tabId: tabObj.id, groupId: groupObj.id, cmdEntryId: "" };
            renderRibbonTree();
          });
          box.appendChild(groupRow);

          if (!groupExpanded) continue;
          for (const cmdItem of groupCmds) {
            const entryId = groupObj.builtin ? `${groupObj.id}:${cmdItem.id}` : cmdItem.id;
            const cmdSelected = !groupObj.builtin
              && selectedTreeNode.type === "command"
              && selectedTreeNode.tabId === tabObj.id
              && selectedTreeNode.groupId === groupObj.id
              && selectedTreeNode.cmdEntryId === entryId;
            const cmdRow = document.createElement("div");
            cmdRow.className = "doc-opt-ribbon-row doc-opt-ribbon-level-2"
              + (groupObj.builtin ? " doc-opt-ribbon-builtin-cmd" : "")
              + (cmdSelected ? " active" : "");
            cmdRow.setAttribute("role", "treeitem");
            cmdRow.setAttribute("aria-level", "3");
            cmdRow.setAttribute("aria-selected", cmdSelected ? "true" : "false");
            cmdRow.dataset.ribbonNodeType = "command";
            cmdRow.dataset.ribbonTabId = tabObj.id;
            cmdRow.dataset.ribbonGroupId = groupObj.id;
            cmdRow.dataset.ribbonCmdEntryId = entryId;
            const cIcon = document.createElement("span");
            cIcon.className = "doc-opt-cmd-glyph";
            cIcon.dataset.icon = cmdItem.icon || "file-plus";
            cIcon.setAttribute("aria-hidden", "true");
            const cText = document.createElement("span");
            cText.className = "doc-opt-ribbon-node-text";
            cText.textContent = cmdItem.label;
            cmdRow.appendChild(cIcon);
            cmdRow.appendChild(cText);
            if (!groupObj.builtin) {
              cmdRow.addEventListener("click", () => {
                syncDraftVisibilityFromDom();
                selectedTreeNode = { type: "command", tabId: tabObj.id, groupId: groupObj.id, cmdEntryId: entryId };
                renderRibbonTree();
              });
            }
            box.appendChild(cmdRow);
          }
        }
      }
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, box);
      syncRibbonControls();
    };

    const addSelectedRibbonCommand = () => {
      const ribbonApi = rc();
      const cmdDef = ribbonApi?.CMD_BY_ID?.[selectedCmdId];
      if (!cmdDef) return;
      syncDraftVisibilityFromDom();
      const sel = resolveSelection();
      let targetTab = sel.tab;
      let targetGroup = sel.group && !sel.group.builtin ? sel.group : null;
      let insertAfterIdx = -1;
      if (sel.type === "command" && targetGroup && sel.cmd) {
        insertAfterIdx = targetGroup.commands.indexOf(sel.cmd);
      } else if (sel.type === "tab" && targetTab && !targetTab.builtin) {
        const customGroups = (targetTab.groups || []).filter((g) => !g.builtin);
        targetGroup = customGroups[customGroups.length - 1] || null;
      }
      if (!targetTab || !targetGroup) {
        setRibbonStatus("사용자 지정 그룹을 선택한 뒤 명령을 추가할 수 있습니다");
        return;
      }
      if (targetGroup.commands.length >= ribbonApi.MAX_CMDS_PER_GROUP) {
        setRibbonStatus("그룹당 최대 명령 수에 도달했습니다");
        return;
      }
      const entry = { id: nextCustomId("rcmd"), cmdId: cmdDef.id, label: cmdDef.label, icon: cmdDef.icon };
      if (insertAfterIdx >= 0) targetGroup.commands.splice(insertAfterIdx + 1, 0, entry);
      else targetGroup.commands.push(entry);
      expandedTabs.add(targetTab.id);
      expandedGroups.add(targetGroup.id);
      selectedTreeNode = { type: "command", tabId: targetTab.id, groupId: targetGroup.id, cmdEntryId: entry.id };
      setRibbonStatus("");
      renderRibbonTree();
      if (draftCmdFilter === "custom") renderRibbonCommands();
    };

    const removeSelectedRibbonNode = () => {
      syncDraftVisibilityFromDom();
      const sel = resolveSelection();
      if (sel.type === "tab" && sel.tab && !sel.tab.builtin) {
        const idx = draftRibbonConfig.tabs.indexOf(sel.tab);
        draftRibbonConfig.tabs.splice(idx, 1);
        const shown = visibleDraftTabs();
        const nextTab = shown[Math.min(idx, shown.length - 1)] || shown[0];
        selectedTreeNode = nextTab ? { type: "tab", tabId: nextTab.id, groupId: "", cmdEntryId: "" } : { type: "none", tabId: "", groupId: "", cmdEntryId: "" };
      } else if (sel.type === "group" && sel.tab && sel.group) {
        const idx = sel.tab.groups.indexOf(sel.group);
        sel.tab.groups.splice(idx, 1);
        const nextGroup = sel.tab.groups[Math.min(idx, sel.tab.groups.length - 1)];
        selectedTreeNode = nextGroup
          ? { type: "group", tabId: sel.tab.id, groupId: nextGroup.id, cmdEntryId: "" }
          : { type: "tab", tabId: sel.tab.id, groupId: "", cmdEntryId: "" };
      } else if (sel.type === "command" && sel.tab && sel.group && !sel.group.builtin && sel.cmd) {
        const idx = sel.group.commands.indexOf(sel.cmd);
        sel.group.commands.splice(idx, 1);
        const nextCmd = sel.group.commands[Math.min(idx, sel.group.commands.length - 1)];
        selectedTreeNode = nextCmd
          ? { type: "command", tabId: sel.tab.id, groupId: sel.group.id, cmdEntryId: nextCmd.id }
          : { type: "group", tabId: sel.tab.id, groupId: sel.group.id, cmdEntryId: "" };
      } else {
        return;
      }
      setRibbonStatus("");
      renderRibbonTree();
      if (draftCmdFilter === "custom") renderRibbonCommands();
    };

    const moveRibbonSelected = (delta) => {
      syncDraftVisibilityFromDom();
      const sel = resolveSelection();
      if (sel.type === "tab" && sel.tab) {
        const all = draftRibbonConfig.tabs;
        const kindIndices = all.map((t, i) => (t.kind === sel.tab.kind ? i : -1)).filter((i) => i >= 0);
        const curPos = kindIndices.indexOf(all.indexOf(sel.tab));
        const nextPos = curPos + delta;
        if (curPos < 0 || nextPos < 0 || nextPos >= kindIndices.length) return;
        const a = kindIndices[curPos];
        const b = kindIndices[nextPos];
        [all[a], all[b]] = [all[b], all[a]];
      } else if (sel.type === "group" && sel.tab && sel.group) {
        const list = sel.tab.groups;
        const idx = list.indexOf(sel.group);
        const next = idx + delta;
        if (idx < 0 || next < 0 || next >= list.length) return;
        [list[idx], list[next]] = [list[next], list[idx]];
      } else if (sel.type === "command" && sel.group && !sel.group.builtin && sel.cmd) {
        const list = sel.group.commands;
        const idx = list.indexOf(sel.cmd);
        const next = idx + delta;
        if (idx < 0 || next < 0 || next >= list.length) return;
        [list[idx], list[next]] = [list[next], list[idx]];
      } else {
        return;
      }
      renderRibbonTree();
    };

    const createNewRibbonTab = () => {
      const ribbonApi = rc();
      const customCount = (draftRibbonConfig.tabs || []).filter((t) => !t.builtin).length;
      if (ribbonApi && customCount >= ribbonApi.MAX_CUSTOM_TABS) {
        setRibbonStatus("사용자 지정 탭 최대 개수에 도달했습니다");
        return;
      }
      syncDraftVisibilityFromDom();
      const sel = resolveSelection();
      const newGroup = { id: nextCustomId("cgroup"), builtin: false, builtinKey: "", label: "새 그룹", icon: "", commands: [] };
      const newTab = { id: nextCustomId("ctab"), builtin: false, kind: "main", label: "새 탭", visible: true, groups: [newGroup] };
      const insertIdx = sel.tab ? draftRibbonConfig.tabs.indexOf(sel.tab) + 1 : draftRibbonConfig.tabs.length;
      draftRibbonConfig.tabs.splice(insertIdx, 0, newTab);
      if (draftTabFilter === "tool") {
        draftTabFilter = "main";
        kit.setSelect("doc-opt-ribbon-tab-filter", "main");
      }
      expandedTabs.add(newTab.id);
      selectedTreeNode = { type: "tab", tabId: newTab.id, groupId: "", cmdEntryId: "" };
      setRibbonStatus("");
      renderRibbonTree();
    };

    const createNewRibbonGroup = () => {
      const ribbonApi = rc();
      syncDraftVisibilityFromDom();
      const sel = resolveSelection();
      if (!sel.tab) return;
      if (ribbonApi && sel.tab.groups.length >= ribbonApi.MAX_GROUPS_PER_TAB) {
        setRibbonStatus("탭당 최대 그룹 수에 도달했습니다");
        return;
      }
      const newGroup = { id: nextCustomId("cgroup"), builtin: false, builtinKey: "", label: "새 그룹", icon: "", commands: [] };
      const insertIdx = sel.group ? sel.tab.groups.indexOf(sel.group) + 1 : sel.tab.groups.length;
      sel.tab.groups.splice(insertIdx, 0, newGroup);
      expandedTabs.add(sel.tab.id);
      selectedTreeNode = { type: "group", tabId: sel.tab.id, groupId: newGroup.id, cmdEntryId: "" };
      setRibbonStatus("");
      renderRibbonTree();
    };

    // 이름 바꾸기 하위 대화상자 (PD-1143): 탭·기본 그룹은 표시 이름만, 사용자 지정 그룹·명령은 기호+표시 이름.
    let renameTarget = null;
    let renamePickedIcon = "";
    const renderRenameSymbols = () => {
      const box = document.getElementById("doc-opt-ribbon-rename-syms");
      if (!box) return;
      const syms = rc()?.RENAME_SYMBOLS || [];
      box.replaceChildren();
      for (const [iconName, iconLabel] of syms) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "doc-opt-ribbon-sym-item" + (iconName === renamePickedIcon ? " active" : "");
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", iconName === renamePickedIcon ? "true" : "false");
        btn.setAttribute("aria-label", iconLabel);
        btn.title = iconLabel;
        btn.dataset.icon = iconName;
        btn.addEventListener("click", () => {
          renamePickedIcon = iconName;
          for (const child of box.querySelectorAll(".doc-opt-ribbon-sym-item")) {
            const on = child.dataset.icon === renamePickedIcon;
            child.classList.toggle("active", on);
            child.setAttribute("aria-selected", on ? "true" : "false");
          }
        });
        box.appendChild(btn);
      }
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, box);
    };

    const openRenameDialog = () => {
      syncDraftVisibilityFromDom();
      const sel = resolveSelection();
      if (sel.type === "none" || (sel.type === "command" && (!sel.group || sel.group.builtin))) return;
      renameTarget = sel;
      const allowIcon = (sel.type === "group" && !sel.group.builtin) || (sel.type === "command" && !sel.group.builtin);
      const currentLabel = sel.type === "tab" ? sel.tab.label : sel.type === "group" ? sel.group.label : sel.cmd.label;
      renamePickedIcon = sel.type === "group" ? (sel.group.icon || "") : sel.type === "command" ? (sel.cmd.icon || "") : "";
      const symWrap = document.getElementById("doc-opt-ribbon-rename-sym-wrap");
      if (symWrap) symWrap.hidden = !allowIcon;
      if (allowIcon) renderRenameSymbols();
      kit.setVal("doc-opt-ribbon-rename-input", currentLabel);
      kit.note("doc-opt-ribbon-rename-status", "");
      kit.openDialog("doc-opt-ribbon-rename-dialog");
      const input = document.getElementById("doc-opt-ribbon-rename-input");
      input?.focus?.();
      input?.select?.();
    };

    document.getElementById("btn-doc-opt-ribbon-rename-ok")?.addEventListener("click", () => {
      if (!renameTarget) return;
      const raw = kit.val("doc-opt-ribbon-rename-input");
      const cleaned = cleanStr(raw, 64, "");
      if (!cleaned) {
        kit.note("doc-opt-ribbon-rename-status", "표시 이름을 입력할 수 있는 값이어야 합니다");
        return;
      }
      if (renameTarget.type === "tab" && renameTarget.tab) {
        renameTarget.tab.label = cleaned;
      } else if (renameTarget.type === "group" && renameTarget.group) {
        renameTarget.group.label = cleaned;
        if (!renameTarget.group.builtin && renamePickedIcon) renameTarget.group.icon = renamePickedIcon;
      } else if (renameTarget.type === "command" && renameTarget.cmd) {
        renameTarget.cmd.label = cleaned;
        if (renamePickedIcon) renameTarget.cmd.icon = renamePickedIcon;
      }
      kit.closeDialog("doc-opt-ribbon-rename-dialog");
      renderRibbonTree();
      if (draftCmdFilter === "custom") renderRibbonCommands();
    });

    // 키보드 사용자 지정 하위 대화상자 (PD-1143).
    const KBD_CATS = Object.freeze([
      ["fileTab", "파일 탭"],
      ["mainTabs", "기본 탭"],
      ["toolTabs", "도구 탭"],
      ["notInRibbon", "리본 메뉴에 없는 명령"],
      ["all", "모든 명령"],
    ]);
    let kbdWorking = {};
    let kbdCat = "fileTab";
    let kbdCmdId = "";
    let kbdPendingKey = "";

    const findAssignedCmdForKey = (combo) => {
      if (!combo) return "";
      for (const [cid, assigned] of Object.entries(kbdWorking)) {
        if (assigned === combo) return cid;
      }
      return "";
    };

    const renderKbdDialog = () => {
      const catBox = document.getElementById("doc-opt-kbd-cats");
      const cmdBox = document.getElementById("doc-opt-kbd-cmds");
      const curBox = document.getElementById("doc-opt-kbd-current");
      if (!catBox || !cmdBox || !curBox) return;
      const ribbonApi = rc();
      catBox.replaceChildren();
      for (const [ck, clabel] of KBD_CATS) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "doc-opt-qat-item" + (ck === kbdCat ? " active" : "");
        b.setAttribute("role", "option");
        b.setAttribute("aria-selected", ck === kbdCat ? "true" : "false");
        b.dataset.kbdCat = ck;
        b.textContent = clabel;
        b.addEventListener("click", () => {
          kbdCat = ck;
          renderKbdDialog();
        });
        catBox.appendChild(b);
      }
      const cmds = ribbonApi ? ribbonApi.filterCommands(kbdCat, draftRibbonConfig) : [];
      if (cmds.length > 0 && !cmds.some((c) => c.id === kbdCmdId)) kbdCmdId = cmds[0].id;
      if (cmds.length === 0) kbdCmdId = "";
      cmdBox.replaceChildren();
      for (const c of cmds) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "doc-opt-qat-item" + (c.id === kbdCmdId ? " active" : "");
        b.setAttribute("role", "option");
        b.setAttribute("aria-selected", c.id === kbdCmdId ? "true" : "false");
        b.dataset.kbdCmd = c.id;
        b.textContent = c.label;
        b.addEventListener("click", () => {
          kbdCmdId = c.id;
          renderKbdDialog();
        });
        cmdBox.appendChild(b);
      }
      const assignedCombo = kbdCmdId ? (kbdWorking[kbdCmdId] || "") : "";
      curBox.replaceChildren();
      if (assignedCombo) {
        const kItem = document.createElement("button");
        kItem.type = "button";
        kItem.className = "doc-opt-qat-item active";
        kItem.setAttribute("role", "option");
        kItem.setAttribute("aria-selected", "true");
        kItem.textContent = assignedCombo;
        curBox.appendChild(kItem);
      }
      const assignBtn = document.getElementById("btn-doc-opt-kbd-assign");
      const remBtn = document.getElementById("btn-doc-opt-kbd-remove");
      const assignedEl = document.getElementById("doc-opt-kbd-assigned");
      const normPending = ribbonApi ? ribbonApi.normalizeShortcutString(kbdPendingKey) : "";
      if (assignBtn) assignBtn.disabled = !kbdCmdId || !normPending;
      if (remBtn) remBtn.disabled = !assignedCombo;
      if (assignedEl) {
        if (normPending) {
          const holder = findAssignedCmdForKey(normPending);
          const holderLabel = holder ? (ribbonApi?.CMD_BY_ID?.[holder]?.label || holder) : "지정 안 됨";
          assignedEl.textContent = `현재 할당 상태: ${holderLabel}`;
        } else {
          assignedEl.textContent = "";
        }
      }
    };

    const openKbdDialog = () => {
      kbdWorking = { ...draftShortcuts };
      kbdCat = "fileTab";
      kbdCmdId = "";
      kbdPendingKey = "";
      kit.setVal("doc-opt-kbd-new", "");
      kit.note("doc-opt-kbd-status", "");
      renderKbdDialog();
      kit.openDialog("doc-opt-kbd-dialog");
    };

    const kbdInput = document.getElementById("doc-opt-kbd-new");
    kbdInput?.addEventListener("keydown", (ev) => {
      if (ev.key === "Tab" || ev.key === "Escape") return;
      if (ev.key === "Backspace" && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        kbdPendingKey = "";
        kbdInput.value = "";
        renderKbdDialog();
        return;
      }
      const formatted = rc()?.formatShortcutEvent?.(ev);
      if (!formatted) return;
      ev.preventDefault?.();
      kbdPendingKey = formatted;
      kbdInput.value = formatted;
      kit.note("doc-opt-kbd-status", "");
      renderKbdDialog();
    });
    kbdInput?.addEventListener("input", () => {
      kbdPendingKey = kbdInput.value;
      renderKbdDialog();
    });
    document.getElementById("btn-doc-opt-kbd-assign")?.addEventListener("click", () => {
      const ribbonApi = rc();
      const norm = ribbonApi?.normalizeShortcutString?.(kbdPendingKey || kit.val("doc-opt-kbd-new"));
      if (!kbdCmdId || !norm) {
        kit.note("doc-opt-kbd-status", "Ctrl 또는 Alt 조합이 포함된 바로 가기 키가 필요합니다");
        return;
      }
      for (const [cid, existing] of Object.entries(kbdWorking)) {
        if (existing === norm) delete kbdWorking[cid];
      }
      kbdWorking[kbdCmdId] = norm;
      kbdPendingKey = "";
      kit.setVal("doc-opt-kbd-new", "");
      kit.note("doc-opt-kbd-status", `${norm} 할당됨`);
      renderKbdDialog();
    });
    document.getElementById("btn-doc-opt-kbd-remove")?.addEventListener("click", () => {
      if (!kbdCmdId || !kbdWorking[kbdCmdId]) return;
      delete kbdWorking[kbdCmdId];
      kit.note("doc-opt-kbd-status", "바로 가기 키 제거됨");
      renderKbdDialog();
    });
    document.getElementById("btn-doc-opt-kbd-reset")?.addEventListener("click", () => {
      kbdWorking = {};
      kbdPendingKey = "";
      kit.setVal("doc-opt-kbd-new", "");
      kit.note("doc-opt-kbd-status", "모든 사용자 지정 바로 가기 키 초기화됨");
      renderKbdDialog();
    });
    document.getElementById("btn-doc-opt-kbd-ok")?.addEventListener("click", () => {
      draftShortcuts = rc() ? rc().cleanShortcuts(kbdWorking) : {};
      kit.closeDialog("doc-opt-kbd-dialog");
    });

    const toggleRibbonMenu = (btnId, menuId) => {
      const menu = document.getElementById(menuId);
      const btn = document.getElementById(btnId);
      if (!menu || !btn) return;
      const opening = menu.hidden;
      closeRibbonMenus();
      if (opening) {
        menu.hidden = false;
        btn.setAttribute("aria-expanded", "true");
        syncRibbonControls();
      }
    };

    const makeQatItem = (key, selected, onClick, labelOverride = "") => {
      const meta = quickMetaOf(key);
      const item = document.createElement("button");
      item.type = "button";
      item.className = "doc-opt-qat-item" + (selected ? " active" : "");
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", selected ? "true" : "false");
      item.dataset.quickCmdKey = key;
      const glyph = document.createElement("span");
      glyph.className = "doc-opt-cmd-glyph";
      glyph.dataset.icon = meta.icon;
      glyph.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.textContent = labelOverride || meta.label;
      item.appendChild(glyph);
      item.appendChild(text);
      item.addEventListener("click", onClick);
      return item;
    };

    const availableQuickKeys = (filter) => {
      const cmds = rc()?.COMMANDS;
      if (!Array.isArray(cmds) || cmds.length === 0) {
        const keys = [...ALL_QUICK_COMMANDS];
        if (filter === "all") keys.unshift(QUICK_SEPARATOR);
        return keys;
      }
      let list;
      if (filter === "all") list = [...cmds];
      else if (filter === "popular") list = cmds.filter((c) => c.cats?.includes("popular"));
      else if (filter === "notInRibbon") list = cmds.filter((c) => c.cats?.includes("notInRibbon"));
      else if (filter === "fileTab") list = cmds.filter((c) => c.cats?.includes("fileTab"));
      else list = cmds.filter((c) => c.tab === filter);
      const collator = new Intl.Collator("ko");
      const keys = list.map((c) => QUICK_CMD_TO_LEGACY[c.id] || c.id);
      keys.sort((a, b) => collator.compare(quickMetaOf(a).label, quickMetaOf(b).label));
      if (filter === "all") keys.unshift(QUICK_SEPARATOR);
      return keys;
    };

    const renderQuickDual = () => {
      const availBox = document.getElementById("doc-opt-quick-available");
      const activeBox = document.getElementById("doc-opt-quick-commands");
      if (!availBox || !activeBox) return;
      const availKeys = availableQuickKeys(draftQuickFilter);
      if (!availKeys.includes(selectedQuickAvail)) selectedQuickAvail = availKeys[0] || "";
      if (draftQuickActive.length > 0 && !draftQuickActive.includes(selectedQuickActive)) {
        selectedQuickActive = draftQuickActive[0];
      }
      if (draftQuickActive.length === 0) selectedQuickActive = "";
      availBox.replaceChildren(
        ...availKeys.map((key) =>
          makeQatItem(key, key === selectedQuickAvail, () => {
            selectedQuickAvail = key;
            renderQuickDual();
          }),
        ),
      );
      activeBox.replaceChildren(
        ...draftQuickActive.map((key) =>
          makeQatItem(
            key,
            key === selectedQuickActive,
            () => {
              selectedQuickActive = key;
              renderQuickDual();
            },
            draftQuickLabels[key] || "",
          ),
        ),
      );
      const addBtn = document.getElementById("btn-doc-opt-quick-add");
      const remBtn = document.getElementById("btn-doc-opt-quick-remove");
      const upBtn = document.getElementById("btn-doc-opt-quick-up");
      const dnBtn = document.getElementById("btn-doc-opt-quick-down");
      const modifyBtn = document.getElementById("btn-doc-opt-quick-modify");
      const activeIdx = draftQuickActive.indexOf(selectedQuickActive);
      const duplicate = selectedQuickAvail !== QUICK_SEPARATOR && draftQuickActive.includes(selectedQuickAvail);
      if (addBtn) addBtn.disabled = !selectedQuickAvail || duplicate || draftQuickActive.length >= 64;
      if (remBtn) remBtn.disabled = activeIdx < 0;
      if (upBtn) upBtn.disabled = activeIdx <= 0;
      if (dnBtn) dnBtn.disabled = activeIdx < 0 || activeIdx >= draftQuickActive.length - 1;
      if (modifyBtn) modifyBtn.disabled = activeIdx < 0 || selectedQuickActive === QUICK_SEPARATOR;
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, availBox);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, activeBox);
    };

    const currentDocLanguage = () => {
      const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const lang = meta?.readWordMeta?.(env.editor?.dataset?.eoWordMeta)?.language;
      return DOC_LANGUAGES.includes(lang) ? lang : options.defaultLanguage;
    };

    document.getElementById("btn-doc-opt-ac-open")?.addEventListener("click", () => {
      openAutoCorrectOptions();
    });
    document.getElementById("btn-doc-opt-proof-check")?.addEventListener("click", () => {
      kit.closeDialog("doc-options-dialog");
      host.dispatchEvent?.(new host.CustomEvent("consorsoffice:doc-proof-open"));
    });
    document.getElementById("doc-opt-ribbon-cmd-filter")?.addEventListener("change", (ev) => {
      draftCmdFilter = ev.target?.value || "popular";
      renderRibbonCommands();
    });
    document.getElementById("doc-opt-ribbon-tab-filter")?.addEventListener("change", (ev) => {
      syncDraftVisibilityFromDom();
      draftTabFilter = ev.target?.value || "main";
      renderRibbonTree();
    });
    document.getElementById("btn-doc-opt-ribbon-add")?.addEventListener("click", addSelectedRibbonCommand);
    document.getElementById("btn-doc-opt-ribbon-remove")?.addEventListener("click", removeSelectedRibbonNode);
    document.getElementById("btn-doc-opt-ribbon-up")?.addEventListener("click", () => moveRibbonSelected(-1));
    document.getElementById("btn-doc-opt-ribbon-down")?.addEventListener("click", () => moveRibbonSelected(1));
    document.getElementById("btn-doc-opt-ribbon-new-tab")?.addEventListener("click", createNewRibbonTab);
    document.getElementById("btn-doc-opt-ribbon-new-group")?.addEventListener("click", createNewRibbonGroup);
    document.getElementById("btn-doc-opt-ribbon-rename")?.addEventListener("click", openRenameDialog);
    document.getElementById("btn-doc-opt-ribbon-shortcuts")?.addEventListener("click", openKbdDialog);
    document.getElementById("btn-doc-opt-ribbon-reset")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleRibbonMenu("btn-doc-opt-ribbon-reset", "doc-opt-ribbon-reset-menu");
    });
    document.getElementById("btn-doc-opt-ribbon-io")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleRibbonMenu("btn-doc-opt-ribbon-io", "doc-opt-ribbon-io-menu");
    });
    document.getElementById("doc-options-dialog")?.addEventListener("click", (ev) => {
      if (!ev.target?.closest?.(".doc-opt-ribbon-menu-wrap")) closeRibbonMenus();
    });
    document.getElementById("btn-doc-opt-ribbon-reset-tab")?.addEventListener("click", () => {
      closeRibbonMenus();
      const ribbonApi = rc();
      const sel = resolveSelection();
      if (!ribbonApi || !sel.tab || !sel.tab.builtin) return;
      const spec = ribbonApi.BUILTIN_TAB_MAP[sel.tab.id];
      if (!spec) return;
      const idx = draftRibbonConfig.tabs.indexOf(sel.tab);
      if (idx >= 0) draftRibbonConfig.tabs[idx] = ribbonApi.createDefaultBuiltinTab(spec);
      selectedTreeNode = { type: "tab", tabId: spec.id, groupId: "", cmdEntryId: "" };
      setRibbonStatus(`${spec.label} 탭이 기본값으로 복원됨`);
      renderRibbonTree();
      if (draftCmdFilter === "custom") renderRibbonCommands();
    });
    const resetAllDraftCustomizations = (statusTarget) => {
      draftRibbonConfig = makeDefaultRibbonDraft();
      draftShortcuts = {};
      draftQuickActive = [...DEFAULT_QUICK_COMMANDS];
      draftQuickLabels = {};
      draftQuickFilter = "popular";
      selectedQuickActive = DEFAULT_QUICK_COMMANDS[0];
      kit.setSelect("doc-opt-quick-filter", draftQuickFilter);
      kit.setChecked("doc-opt-quick-show", true);
      kit.setSelect("doc-opt-quick-position", "above");
      kit.setChecked("doc-opt-quick-labels", false);
      expandedTabs.clear();
      expandedTabs.add("home");
      expandedGroups.clear();
      selectedTreeNode = { type: "tab", tabId: RIBBON_TABS[0], groupId: "", cmdEntryId: "" };
      const msg = "모든 사용자 지정이 기본값으로 복원됨";
      setRibbonStatus(msg);
      setQuickStatus(msg);
      renderRibbonTree();
      renderRibbonCommands();
      renderQuickDual();
    };
    document.getElementById("btn-doc-opt-ribbon-reset-all")?.addEventListener("click", () => {
      closeRibbonMenus();
      resetAllDraftCustomizations();
    });
    const exportDraftCustomization = (statusTarget) => {
      syncDraftVisibilityFromDom();
      const ribbonApi = rc();
      if (!ribbonApi) return;
      const payload = ribbonApi.exportPayload(
        draftRibbonConfig,
        cleanQuickList(draftQuickActive),
        kit.checked("doc-opt-quick-show"),
        draftShortcuts,
        {
          quickToolbarPosition: kit.val("doc-opt-quick-position") === "below" ? "below" : "above",
          quickShowLabels: kit.checked("doc-opt-quick-labels"),
          quickLabels: draftQuickLabels,
        },
      );
      try {
        if (typeof host.Blob === "function" && typeof host.URL?.createObjectURL === "function") {
          const blob = new host.Blob([payload], { type: "application/json;charset=utf-8" });
          const url = host.URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "ConsorsOffice-DOC.exportedUI";
          a.click?.();
          host.URL.revokeObjectURL?.(url);
        }
        statusTarget("사용자 지정 파일 내보내기 완료");
      } catch {
        statusTarget("사용자 지정 파일을 내보낼 수 없습니다");
      }
    };
    document.getElementById("btn-doc-opt-ribbon-export")?.addEventListener("click", () => {
      closeRibbonMenus();
      exportDraftCustomization(setRibbonStatus);
    });
    const importFileInput = document.getElementById("doc-opt-ribbon-import-file");
    document.getElementById("btn-doc-opt-ribbon-import")?.addEventListener("click", () => {
      closeRibbonMenus();
      if (importFileInput) {
        importFileInput.value = "";
        importFileInput.click?.();
      }
    });
    const applyImportedTextToDraft = (rawText) => {
      const ribbonApi = rc();
      if (!ribbonApi) return { ok: false, error: "가져오기 모듈을 찾을 수 없습니다" };
      const res = ribbonApi.parseImportPayload(rawText);
      if (!res.ok) {
        setRibbonStatus(res.error);
        setQuickStatus(res.error);
        return res;
      }
      draftRibbonConfig = res.ribbon;
      if (Array.isArray(res.quickCommands)) {
        draftQuickActive = cleanQuickList(res.quickCommands);
        selectedQuickActive = draftQuickActive[0] || "";
      }
      if (typeof res.showQuickToolbar === "boolean") kit.setChecked("doc-opt-quick-show", res.showQuickToolbar);
      if (res.quickToolbarPosition === "above" || res.quickToolbarPosition === "below") {
        kit.setSelect("doc-opt-quick-position", res.quickToolbarPosition);
      }
      if (typeof res.quickShowLabels === "boolean") kit.setChecked("doc-opt-quick-labels", res.quickShowLabels);
      if (res.quickLabels && typeof res.quickLabels === "object") draftQuickLabels = cleanQuickLabels(res.quickLabels);
      draftShortcuts = res.customShortcuts || {};
      selectedTreeNode = { type: "tab", tabId: draftRibbonConfig.tabs[0]?.id || RIBBON_TABS[0], groupId: "", cmdEntryId: "" };
      const msg = "사용자 지정 파일 가져오기 완료";
      setRibbonStatus(msg);
      setQuickStatus(msg);
      renderRibbonTree();
      renderRibbonCommands();
      renderQuickDual();
      return { ok: true };
    };
    importFileInput?.addEventListener("change", () => {
      const file = importFileInput.files?.[0];
      if (!file) return;
      const ribbonApi = rc();
      if (ribbonApi && file.size > ribbonApi.MAX_IMPORT_BYTES) {
        setRibbonStatus("사용자 지정 파일 크기가 허용 범위를 초과했습니다");
        return;
      }
      if (typeof file.text === "function") {
        void file.text().then((txt) => applyImportedTextToDraft(txt)).catch(() => setRibbonStatus("사용자 지정 파일을 읽을 수 없습니다"));
      }
    });
    document.getElementById("doc-opt-quick-scope")?.addEventListener("change", () => setQuickStatus(""));
    document.getElementById("doc-opt-quick-filter")?.addEventListener("change", (ev) => {
      draftQuickFilter = ev.target?.value || "popular";
      selectedQuickAvail = "";
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-add")?.addEventListener("click", () => {
      if (!selectedQuickAvail) return;
      if (selectedQuickAvail !== QUICK_SEPARATOR && draftQuickActive.includes(selectedQuickAvail)) return;
      if (draftQuickActive.length >= 64) return;
      draftQuickActive = [...draftQuickActive, selectedQuickAvail];
      selectedQuickActive = selectedQuickAvail;
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-remove")?.addEventListener("click", () => {
      const idx = draftQuickActive.indexOf(selectedQuickActive);
      if (idx < 0) return;
      const copy = [...draftQuickActive];
      copy.splice(idx, 1);
      draftQuickActive = copy;
      if (selectedQuickActive !== QUICK_SEPARATOR) delete draftQuickLabels[selectedQuickActive];
      selectedQuickActive = draftQuickActive[Math.min(idx, draftQuickActive.length - 1)] || "";
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-up")?.addEventListener("click", () => {
      const idx = draftQuickActive.indexOf(selectedQuickActive);
      if (idx <= 0) return;
      const copy = [...draftQuickActive];
      [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
      draftQuickActive = copy;
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-down")?.addEventListener("click", () => {
      const idx = draftQuickActive.indexOf(selectedQuickActive);
      if (idx < 0 || idx >= draftQuickActive.length - 1) return;
      const copy = [...draftQuickActive];
      [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
      draftQuickActive = copy;
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-modify")?.addEventListener("click", () => {
      const idx = draftQuickActive.indexOf(selectedQuickActive);
      if (idx < 0 || selectedQuickActive === QUICK_SEPARATOR) return;
      quickModifyKey = selectedQuickActive;
      const meta = quickMetaOf(quickModifyKey);
      kit.setVal("doc-opt-quick-modify-input", draftQuickLabels[quickModifyKey] || "");
      const input = document.getElementById("doc-opt-quick-modify-input");
      input?.setAttribute?.("placeholder", meta.label || "");
      kit.note("doc-opt-quick-modify-status", "");
      kit.openDialog("doc-opt-quick-modify-dialog");
      input?.focus?.();
      input?.select?.();
    });
    document.getElementById("btn-doc-opt-quick-modify-ok")?.addEventListener("click", () => {
      if (!quickModifyKey) return;
      const raw = String(document.getElementById("doc-opt-quick-modify-input")?.value ?? "");
      const cleaned = cleanStr(raw, 64, "");
      if (raw.trim() && !cleaned) {
        kit.note("doc-opt-quick-modify-status", "표시 이름을 입력할 수 있는 값이어야 합니다");
        return;
      }
      if (cleaned) draftQuickLabels[quickModifyKey] = cleaned;
      else delete draftQuickLabels[quickModifyKey];
      quickModifyKey = "";
      kit.closeDialog("doc-opt-quick-modify-dialog");
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-reset")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleRibbonMenu("btn-doc-opt-quick-reset", "doc-opt-quick-reset-menu");
    });
    document.getElementById("btn-doc-opt-quick-io")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleRibbonMenu("btn-doc-opt-quick-io", "doc-opt-quick-io-menu");
    });
    document.getElementById("btn-doc-opt-quick-reset-quick")?.addEventListener("click", () => {
      closeRibbonMenus();
      draftQuickActive = [...DEFAULT_QUICK_COMMANDS];
      draftQuickLabels = {};
      draftQuickFilter = "popular";
      selectedQuickActive = DEFAULT_QUICK_COMMANDS[0];
      kit.setSelect("doc-opt-quick-filter", draftQuickFilter);
      kit.setChecked("doc-opt-quick-show", true);
      kit.setSelect("doc-opt-quick-position", "above");
      kit.setChecked("doc-opt-quick-labels", false);
      const msg = "빠른 실행 도구 모음이 기본값으로 복원됨";
      setQuickStatus(msg);
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-reset-all")?.addEventListener("click", () => {
      closeRibbonMenus();
      resetAllDraftCustomizations();
    });
    document.getElementById("btn-doc-opt-quick-import")?.addEventListener("click", () => {
      closeRibbonMenus();
      if (importFileInput) {
        importFileInput.value = "";
        importFileInput.click?.();
      }
    });
    document.getElementById("btn-doc-opt-quick-export")?.addEventListener("click", () => {
      closeRibbonMenus();
      exportDraftCustomization(setQuickStatus);
    });

    const syncSoundSchemeDisabled = () => {
      const soundCb = document.getElementById("doc-opt-a11y-sound");
      const schemeSel = document.getElementById("doc-opt-a11y-sound-scheme");
      if (schemeSel) schemeSel.disabled = !soundCb?.checked;
    };
    document.getElementById("doc-opt-a11y-sound")?.addEventListener("change", syncSoundSchemeDisabled);

    const syncAdvSubControls = () => {
      for (const [parentId, childIds] of ADV_SUB_CONTROLS) {
        const parent = document.getElementById(parentId);
        for (const childId of childIds) {
          const child = document.getElementById(childId);
          if (child) child.disabled = !parent?.checked;
        }
      }
    };
    for (const [parentId] of ADV_SUB_CONTROLS) {
      document.getElementById(parentId)?.addEventListener("change", syncAdvSubControls);
    }

    let syncingAdvMirror = false;
    const syncAdvMirror = (sourceId, targetId) => {
      if (syncingAdvMirror) return;
      const src = document.getElementById(sourceId);
      const dst = document.getElementById(targetId);
      if (!src || !dst || dst.checked === src.checked) return;
      syncingAdvMirror = true;
      try {
        kit.setChecked(targetId, src.checked);
      } finally {
        syncingAdvMirror = false;
      }
    };
    for (const [firstId, secondId] of ADV_MIRROR_PAIRS) {
      document.getElementById(firstId)?.addEventListener("change", () => syncAdvMirror(firstId, secondId));
      document.getElementById(secondId)?.addEventListener("change", () => syncAdvMirror(secondId, firstId));
    }
    const syncAdvMirrors = () => {
      for (const [firstId, secondId] of ADV_MIRROR_PAIRS) syncAdvMirror(firstId, secondId);
      syncAdvSubControls();
    };

    document.getElementById("btn-doc-opt-general-privacy")?.addEventListener("click", () => {
      activateTab("trust");
    });

    let draftDisplay = [...DEFAULTS.displayLanguages];
    let draftAuthoring = [...DEFAULTS.authoringLanguages];
    let selectedDisplay = draftDisplay[0];
    let selectedAuthoring = draftAuthoring[0];
    let selectedDisplayAdd = "";
    let selectedAuthoringAdd = "";

    const displayName = (code) => code === SYSTEM_DISPLAY
      ? `Windows와 동일 [${LANGUAGE_NAMES[SYSTEM_DISPLAY_LANGUAGE] || "한국어"}]`
      : (DISPLAY_LANGUAGE_NAMES[code] || LANGUAGE_NAMES[code] || code);
    const isDisplayInstalled = (code) => code === SYSTEM_DISPLAY || code === SYSTEM_DISPLAY_LANGUAGE;

    const renderLanguageLists = () => {
      const makeRow = (code, kind, index, preferred) => {
        const row = document.createElement("div");
        const active = (kind === "display" ? selectedDisplay : selectedAuthoring) === code;
        row.className = "doc-opt-lang-row" + (active ? " active" : "") + (preferred ? " preferred" : "");
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", active ? "true" : "false");
        row.dataset.langCode = code;
        if (kind === "display") {
          const num = document.createElement("span");
          num.className = "doc-opt-lang-num";
          num.textContent = `${index + 1}.`;
          row.appendChild(num);
        }
        const name = document.createElement("span");
        name.className = "doc-opt-lang-name";
        name.textContent = kind === "display" ? displayName(code) : (LANGUAGE_NAMES[code] || code);
        row.appendChild(name);
        if (preferred) {
          const pref = document.createElement("span");
          pref.className = "doc-opt-lang-pref";
          pref.textContent = "<기본 설정>";
          row.appendChild(pref);
        }
        const status = document.createElement("span");
        status.className = "doc-opt-lang-status";
        if (kind === "display") {
          if (!isDisplayInstalled(code)) {
            status.textContent = "설치 가능";
            status.classList.add("available");
          }
        } else {
          status.textContent = "교정이 설치됨";
        }
        row.appendChild(status);
        row.addEventListener("click", () => {
          if (kind === "display") selectedDisplay = code;
          else selectedAuthoring = code;
          renderLanguageLists();
        });
        row.addEventListener("dblclick", () => {
          if (kind === "display") {
            selectedDisplay = code;
            setDisplayPreferred();
          } else {
            selectedAuthoring = code;
            setAuthoringPreferred();
          }
        });
        return row;
      };
      const displayBox = document.getElementById("doc-opt-display-list");
      if (displayBox) displayBox.replaceChildren(...draftDisplay.map((code, i) => makeRow(code, "display", i, i === 0)));
      const authoringBox = document.getElementById("doc-opt-authoring-list");
      if (authoringBox) authoringBox.replaceChildren(...draftAuthoring.map((code, i) => makeRow(code, "authoring", i, i === 0)));
      const di = draftDisplay.indexOf(selectedDisplay);
      const ai = draftAuthoring.indexOf(selectedAuthoring);
      const setDisabled = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.disabled = Boolean(value);
      };
      setDisabled("btn-doc-opt-display-up", di <= 0);
      setDisabled("btn-doc-opt-display-down", di < 0 || di >= draftDisplay.length - 1);
      setDisabled("btn-doc-opt-display-preferred", di <= 0);
      setDisabled("btn-doc-opt-authoring-remove", ai <= 0 || draftAuthoring.length <= 1);
      setDisabled("btn-doc-opt-authoring-preferred", ai <= 0);
      setDisabled("btn-doc-opt-authoring-add", DOC_LANGUAGES.every((code) => draftAuthoring.includes(code)));
    };

    const moveDisplay = (delta) => {
      const i = draftDisplay.indexOf(selectedDisplay);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= draftDisplay.length) return;
      [draftDisplay[i], draftDisplay[j]] = [draftDisplay[j], draftDisplay[i]];
      renderLanguageLists();
    };

    const setDisplayPreferred = () => {
      const i = draftDisplay.indexOf(selectedDisplay);
      if (i <= 0) return;
      draftDisplay.splice(i, 1);
      draftDisplay.unshift(selectedDisplay);
      renderLanguageLists();
    };

    const setAuthoringPreferred = () => {
      const i = draftAuthoring.indexOf(selectedAuthoring);
      if (i <= 0) return;
      draftAuthoring.splice(i, 1);
      draftAuthoring.unshift(selectedAuthoring);
      renderLanguageLists();
    };

    const removeAuthoring = () => {
      const i = draftAuthoring.indexOf(selectedAuthoring);
      if (i <= 0 || draftAuthoring.length <= 1) return;
      draftAuthoring.splice(i, 1);
      selectedAuthoring = draftAuthoring[Math.min(i, draftAuthoring.length - 1)];
      renderLanguageLists();
    };

    const renderDisplayAddList = () => {
      const box = document.getElementById("doc-opt-display-add-list");
      if (!box) return;
      box.replaceChildren(...DISPLAY_LANGUAGE_DEFS.map(([code, ko, native]) => {
        const row = document.createElement("div");
        const active = code === selectedDisplayAdd;
        row.className = "doc-opt-lang-row" + (active ? " active" : "");
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", active ? "true" : "false");
        row.dataset.langCode = code;
        const name = document.createElement("span");
        name.className = "doc-opt-lang-name";
        name.textContent = `${ko} [${native}]`;
        row.appendChild(name);
        row.addEventListener("click", () => {
          selectedDisplayAdd = code;
          renderDisplayAddList();
        });
        return row;
      }));
      box.querySelector?.(".doc-opt-lang-row.active")?.scrollIntoView?.({ block: "nearest" });
    };

    const openDisplayAddDialog = () => {
      selectedDisplayAdd = DISPLAY_LANGUAGE_DEFS.some(([code]) => code === "en-US")
        ? "en-US"
        : (DISPLAY_LANGUAGE_DEFS[0]?.[0] || "");
      kit.openDialog("doc-opt-display-add-dialog");
      const pref = document.getElementById("doc-opt-display-add-preferred");
      if (pref) pref.checked = true;
      kit.note("doc-opt-display-add-status", "");
      kit.note("doc-opt-display-status", "");
      renderDisplayAddList();
    };

    const availableAuthoring = () => DOC_LANGUAGES.filter((code) => !draftAuthoring.includes(code));

    const renderAuthoringAddList = () => {
      const box = document.getElementById("doc-opt-authoring-add-list");
      if (!box) return;
      const available = availableAuthoring();
      box.replaceChildren(...available.map((code) => {
        const row = document.createElement("div");
        const active = code === selectedAuthoringAdd;
        row.className = "doc-opt-lang-row" + (active ? " active" : "");
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", active ? "true" : "false");
        row.dataset.langCode = code;
        const name = document.createElement("span");
        name.className = "doc-opt-lang-name";
        name.textContent = LANGUAGE_NAMES[code] || code;
        row.appendChild(name);
        const status = document.createElement("span");
        status.className = "doc-opt-lang-status";
        status.textContent = "교정이 설치됨";
        row.appendChild(status);
        row.addEventListener("click", () => {
          selectedAuthoringAdd = code;
          renderAuthoringAddList();
        });
        return row;
      }));
    };

    const openAuthoringAddDialog = () => {
      const available = availableAuthoring();
      if (!available.length) {
        kit.note("doc-opt-authoring-status", "추가 가능한 언어 없음");
        return;
      }
      selectedAuthoringAdd = available[0];
      kit.openDialog("doc-opt-authoring-add-dialog");
      kit.note("doc-opt-authoring-add-status", "");
      kit.note("doc-opt-authoring-status", "");
      renderAuthoringAddList();
    };

    document.getElementById("btn-doc-opt-display-add")?.addEventListener("click", openDisplayAddDialog);
    document.getElementById("btn-doc-opt-display-up")?.addEventListener("click", () => moveDisplay(-1));
    document.getElementById("btn-doc-opt-display-down")?.addEventListener("click", () => moveDisplay(1));
    document.getElementById("btn-doc-opt-display-preferred")?.addEventListener("click", setDisplayPreferred);
    document.getElementById("btn-doc-opt-display-add-ok")?.addEventListener("click", () => {
      if (!selectedDisplayAdd) {
        kit.note("doc-opt-display-add-status", "선택된 언어 없음");
        return;
      }
      draftDisplay = draftDisplay.filter((code) => code !== selectedDisplayAdd);
      if (document.getElementById("doc-opt-display-add-preferred")?.checked) draftDisplay.unshift(selectedDisplayAdd);
      else draftDisplay.push(selectedDisplayAdd);
      selectedDisplay = selectedDisplayAdd;
      kit.closeDialog("doc-opt-display-add-dialog");
      renderLanguageLists();
      const label = displayName(selectedDisplayAdd);
      kit.note("doc-opt-display-status", isDisplayInstalled(selectedDisplayAdd) ? "" : `${label}: 언어 팩 설치 필요`);
    });
    document.getElementById("btn-doc-opt-authoring-add")?.addEventListener("click", openAuthoringAddDialog);
    document.getElementById("btn-doc-opt-authoring-remove")?.addEventListener("click", removeAuthoring);
    document.getElementById("btn-doc-opt-authoring-preferred")?.addEventListener("click", setAuthoringPreferred);
    document.getElementById("btn-doc-opt-authoring-add-ok")?.addEventListener("click", () => {
      const code = selectedAuthoringAdd;
      if (!code || !DOC_LANGUAGES.includes(code) || draftAuthoring.includes(code)) {
        kit.note("doc-opt-authoring-add-status", "선택된 언어 없음");
        return;
      }
      draftAuthoring.push(code);
      selectedAuthoring = code;
      kit.closeDialog("doc-opt-authoring-add-dialog");
      renderLanguageLists();
    });

    document.getElementById("btn-doc-opt-ok")?.addEventListener("click", () => {
      for (const [checkId, buttonId, key] of MARK_SWITCHES) {
        if (kit.checked(checkId) !== (env.editor?.dataset?.[key] === "true")) document.getElementById(buttonId)?.click();
      }
      const displayLanguages = draftDisplay.length ? [...draftDisplay] : [...DEFAULTS.displayLanguages];
      const authoringLanguages = draftAuthoring.length ? [...draftAuthoring] : [...DEFAULTS.authoringLanguages];
      const language = DOC_LANGUAGES.includes(authoringLanguages[0]) ? authoringLanguages[0] : "ko-KR";
      const themeChoice = kit.val("doc-opt-theme");
      if (themeChoice && host.__CONSORSOFFICE_THEME__?.getMode?.() !== themeChoice) {
        host.__CONSORSOFFICE_THEME__?.setMode?.(themeChoice);
      }
      // Read live checkbox state from the DOM too so direct test mutations on checkboxes stay honored.
      syncDraftVisibilityFromDom();
      const ribbonApi = rc();
      const nextRibbonConfig = ribbonApi ? ribbonApi.cloneConfig(draftRibbonConfig) : null;
      const nextHiddenRibbon = nextRibbonConfig
        ? ribbonApi.deriveHiddenTabs(nextRibbonConfig)
        : (draftRibbonConfig.tabs || []).filter((t) => t.kind === "main" && t.visible === false).map((t) => t.id);
      const nextRibbonOrder = nextRibbonConfig
        ? ribbonApi.deriveTabOrder(nextRibbonConfig)
        : cleanFullOrder((draftRibbonConfig.tabs || []).map((t) => t.id), RIBBON_TABS);
      const nextShortcuts = ribbonApi ? ribbonApi.cleanShortcuts(draftShortcuts) : {};
      const nextQuick = cleanQuickList(draftQuickActive);
      const nextHiddenQuick = DEFAULT_QUICK_COMMANDS.filter((k) => !nextQuick.includes(k));
      const rawQuickLabels = cleanQuickLabels(draftQuickLabels);
      const nextQuickLabels = {};
      for (const [key, label] of Object.entries(rawQuickLabels)) {
        if (nextQuick.includes(key)) nextQuickLabels[key] = label;
      }
      const soundScheme = SOUND_SCHEMES.includes(kit.val("doc-opt-a11y-sound-scheme"))
        ? kit.val("doc-opt-a11y-sound-scheme")
        : "modern";
      options = {
        tabMarks: kit.checked("doc-opt-tab-marks"),
        showSpaces: kit.checked("doc-opt-show-spaces"),
        showHighlight: kit.checked("doc-opt-show-highlight"),
        printBackground: kit.checked("doc-opt-print-background"),
        showPageGap: kit.checked("doc-opt-show-page-gap"),
        showHidden: kit.checked("doc-opt-show-hidden"),
        showOptionalHyphens: kit.checked("doc-opt-show-opt-hyphens"),
        showAnchors: kit.checked("doc-opt-show-anchors"),
        showOptionalBreaks: kit.checked("doc-opt-show-opt-breaks"),
        docTooltips: kit.checked("doc-opt-doc-tooltips"),
        printDrawings: kit.checked("doc-opt-print-drawings"),
        printHidden: kit.checked("doc-opt-print-hidden"),
        printUpdateFields: kit.checked("doc-opt-print-update-fields"),
        printUpdateLinks: kit.checked("doc-opt-print-update-links"),
        printDocProps: kit.checked("doc-opt-print-doc-props"),
        userName: cleanStr(kit.val("doc-opt-user-name"), 64, DEFAULTS.userName),
        userInitials: cleanStr(kit.val("doc-opt-user-initials"), 16, ""),
        alwaysUsePersonal: kit.checked("doc-opt-always-use-personal"),
        officeBackground: OFFICE_BACKGROUNDS.includes(kit.val("doc-opt-office-background"))
          ? kit.val("doc-opt-office-background")
          : "clouds",
        miniToolbar: kit.checked("doc-opt-mini-toolbar"),
        livePreview: kit.checked("doc-opt-live-preview"),
        keepPageColor: kit.checked("doc-opt-keep-page-color"),
        autoCorrectQuotes: kit.checked("doc-opt-ac-quotes"),
        autoCorrectArrows: kit.checked("doc-opt-ac-arrows"),
        autoCorrectCap: kit.checked("doc-opt-ac-cap"),
        autoCorrectShowOptionsButton: kit.checked("doc-opt-ac-show-button"),
        autoCorrectTwoCaps: kit.checked("doc-opt-ac-two-caps"),
        autoCorrectTableCaps: kit.checked("doc-opt-ac-table-caps"),
        autoCorrectWeekdays: kit.checked("doc-opt-ac-weekdays"),
        autoCorrectCapsLock: kit.checked("doc-opt-ac-capslock"),
        autoCorrectKoreanEnglish: kit.checked("doc-opt-ac-korean-english"),
        autoCorrectReplaceList: kit.checked("doc-opt-ac-list"),
        autoCorrectReplacements: cleanReplacements(draftReplacements),
        autoCorrectOrdinals: kit.checked("doc-opt-ac-ordinals"),
        autoCorrectDashes: kit.checked("doc-opt-ac-dashes"),
        proofIgnoreUppercase: kit.checked("doc-opt-proof-ignore-uppercase"),
        proofIgnoreNumbers: kit.checked("doc-opt-proof-ignore-numbers"),
        proofIgnoreAddresses: kit.checked("doc-opt-proof-ignore-addresses"),
        proofFlagRepeated: kit.checked("doc-opt-proof-flag-repeated"),
        proofMainWordListOnly: kit.checked("doc-opt-proof-main-wordlist"),
        proofCheckTyping: kit.checked("doc-opt-proof-check-typing"),
        proofMarkGrammar: kit.checked("doc-opt-proof-mark-grammar"),
        proofConfusedWords: kit.checked("doc-opt-proof-confused-words"),
        proofEditorRefine: kit.checked("doc-opt-proof-editor-refine"),
        proofReadability: kit.checked("doc-opt-proof-readability"),
        proofWritingStyle: PROOF_WRITING_STYLES.includes(kit.val("doc-opt-proof-writing-style"))
          ? kit.val("doc-opt-proof-writing-style")
          : "suggestion",
        proofHideCurrentDoc: kit.checked("doc-opt-proof-hide-current"),
        proofExceptionDoc: cleanStr(kit.val("doc-opt-proof-exception-doc"), 64, "current") || "current",
        defaultSaveFormat: SAVE_FORMATS.includes(kit.val("doc-opt-save-fmt")) ? kit.val("doc-opt-save-fmt") : "docx",
        autoRecoverMinutes: clampInt(kit.val("doc-opt-autorecover-min"), 1, 120, 10),
        autoSaveCloud: kit.checked("doc-opt-save-autosave-cloud"),
        autoRecoverEnabled: kit.checked("doc-opt-save-autorecover-enabled"),
        keepRecoveredVersion: kit.checked("doc-opt-save-keep-recovered"),
        autoRecoverPath: cleanStr(kit.val("doc-opt-save-autorecover-path"), SAVE_PATH_MAX, DEFAULTS.autoRecoverPath),
        backstageOffOnShortcut: kit.checked("doc-opt-save-backstage-off"),
        showAdditionalSaveLocations: kit.checked("doc-opt-save-show-locations"),
        defaultSaveToComputer: kit.checked("doc-opt-save-default-computer"),
        localFilePath: cleanStr(kit.val("doc-opt-save-local-path"), SAVE_PATH_MAX, DEFAULTS.localFilePath),
        templateFilePath: cleanStr(kit.val("doc-opt-save-template-path"), SAVE_PATH_MAX, ""),
        serverDraftPath: cleanStr(kit.val("doc-opt-save-server-draft-path"), SAVE_PATH_MAX, DEFAULTS.serverDraftPath),
        sharePrecisionDoc: SHARE_PRECISION_DOCS.includes(kit.val("doc-opt-save-share-precision")) ? kit.val("doc-opt-save-share-precision") : "current",
        embedFonts: kit.checked("doc-opt-save-embed-fonts"),
        embedFontsUsedOnly: kit.checked("doc-opt-save-embed-used"),
        embedFontsExcludeSystem: kit.checked("doc-opt-save-embed-no-system"),
        cacheDays: clampInt(kit.val("doc-opt-save-cache-days"), 1, 365, 14),
        cacheDeleteOnClose: kit.checked("doc-opt-save-cache-delete-on-close"),
        defaultLanguage: language,
        displayLanguages,
        authoringLanguages,
        a11yLiveCheck: kit.checked("doc-opt-a11y-live"),
        a11ySound: kit.checked("doc-opt-a11y-sound"),
        a11ySoundScheme: soundScheme,
        a11yAnimation: kit.checked("doc-opt-a11y-animation"),
        a11yScreenTipShortcuts: kit.checked("doc-opt-a11y-shortcuts"),
        showStartScreen: kit.checked("doc-opt-a11y-start-screen"),
        a11yExpandHeadings: kit.checked("doc-opt-a11y-expand-headings"),
        rulerUnit: RULER_UNITS.includes(kit.val("doc-opt-ruler-unit")) ? kit.val("doc-opt-ruler-unit") : "cm",
        dragDropEdit: kit.checked("doc-opt-drag-edit"),
        ctrlClickLink: kit.checked("doc-opt-ctrl-click-link"),
        defaultPasteMode: PASTE_MODES.includes(kit.val("doc-opt-paste-mode")) ? kit.val("doc-opt-paste-mode") : "keep",
        showBookmarks: kit.checked("doc-opt-show-bookmarks"),
        showTextBounds: kit.checked("doc-opt-show-text-bounds"),
        advTypingReplaces: kit.checked("doc-opt-adv-typing-replaces"),
        advSelectWord: kit.checked("doc-opt-adv-select-word"),
        advDrawingCanvas: kit.checked("doc-opt-adv-drawing-canvas"),
        advSmartParagraph: kit.checked("doc-opt-adv-smart-paragraph"),
        advSmartCursor: kit.checked("doc-opt-adv-smart-cursor"),
        advOvertypeControl: kit.checked("doc-opt-adv-overtype-control"),
        advOvertypeMode: kit.checked("doc-opt-adv-overtype-mode"),
        advPromptUpdateStyle: kit.checked("doc-opt-adv-prompt-update-style"),
        advStandardListStyle: kit.checked("doc-opt-adv-standard-list-style"),
        advTrackFormatting: kit.checked("doc-opt-adv-track-formatting"),
        advTrackFormattingErrors: kit.checked("doc-opt-adv-track-formatting-errors"),
        advUpdateStyleMatch: pick(kit.val("doc-opt-adv-update-style-match"), ADV_UPDATE_STYLE_MATCHES, DEFAULTS.advUpdateStyleMatch),
        advClickAndType: kit.checked("doc-opt-adv-click-and-type"),
        advDefaultParagraphStyle: pick(kit.val("doc-opt-adv-default-paragraph-style"), ADV_DEFAULT_PARAGRAPH_STYLES, DEFAULTS.advDefaultParagraphStyle),
        advAutoComplete: kit.checked("doc-opt-adv-auto-complete"),
        advNoScreenshotHyperlink: kit.checked("doc-opt-adv-no-screenshot-hyperlink"),
        advPasteSameDoc: pick(kit.val("doc-opt-adv-paste-same-doc"), ADV_PASTE_SAME_DOC, DEFAULTS.advPasteSameDoc),
        advPasteCrossDoc: pick(kit.val("doc-opt-adv-paste-cross-doc"), ADV_PASTE_CROSS_DOC, DEFAULTS.advPasteCrossDoc),
        advPasteStyleConflict: pick(kit.val("doc-opt-adv-paste-style-conflict"), ADV_PASTE_STYLE_CONFLICTS, DEFAULTS.advPasteStyleConflict),
        advPictureFormat: pick(kit.val("doc-opt-adv-picture-format"), ADV_PICTURE_FORMATS, DEFAULTS.advPictureFormat),
        advKeepBullets: kit.checked("doc-opt-adv-keep-bullets"),
        advPasteInsertKey: kit.checked("doc-opt-adv-paste-insert-key"),
        advShowPasteOptions: kit.checked("doc-opt-adv-show-paste-options"),
        advAutoAdjustFormatting: kit.checked("doc-opt-adv-auto-adjust-formatting"),
        advImageScope: pick(kit.val("doc-opt-adv-image-scope"), ADV_DOC_SCOPES, DEFAULTS.advImageScope),
        advDiscardEditData: kit.checked("doc-opt-adv-discard-edit-data"),
        advNoCompress: kit.checked("doc-opt-adv-no-compress"),
        advImageResolution: pick(kit.val("doc-opt-adv-image-resolution"), ADV_IMAGE_RESOLUTIONS, DEFAULTS.advImageResolution),
        advChartScope: pick(kit.val("doc-opt-adv-chart-scope"), ADV_DOC_SCOPES, DEFAULTS.advChartScope),
        advChartProperties: kit.checked("doc-opt-adv-chart-properties"),
        advShowBgPrintLayout: kit.checked("doc-opt-adv-show-bg-print-layout"),
        advShowTextWrapped: kit.checked("doc-opt-adv-show-text-wrapped"),
        advPicturePlaceholders: kit.checked("doc-opt-adv-picture-placeholders"),
        advShowDrawings: kit.checked("doc-opt-adv-show-drawings"),
        advShowTextAnimation: kit.checked("doc-opt-adv-show-text-animation"),
        advShowSmartTags: kit.checked("doc-opt-adv-show-smart-tags"),
        advShowCropMarks: kit.checked("doc-opt-adv-show-crop-marks"),
        advShowFieldCodes: kit.checked("doc-opt-adv-show-field-codes"),
        advFieldShading: pick(kit.val("doc-opt-adv-field-shading"), ADV_FIELD_SHADINGS, DEFAULTS.advFieldShading),
        advUseDraftFont: kit.checked("doc-opt-adv-use-draft-font"),
        advDraftFontName: pick(kit.val("doc-opt-adv-draft-font-name"), ADV_DRAFT_FONT_NAMES, DEFAULTS.advDraftFontName),
        advDraftFontSize: pick(kit.val("doc-opt-adv-draft-font-size"), ADV_DRAFT_FONT_SIZES, DEFAULTS.advDraftFontSize),
        advPrinterFonts: kit.checked("doc-opt-adv-printer-fonts"),
        advRecentDocs: clampInt(kit.val("doc-opt-adv-recent-docs"), 0, 50, 25),
        advQuickRecent: kit.checked("doc-opt-adv-quick-recent"),
        advQuickRecentCount: clampInt(kit.val("doc-opt-adv-quick-recent-count"), 0, 50, 4),
        advPinnedFolders: clampInt(kit.val("doc-opt-adv-pinned-folders"), 0, 50, 5),
        advStyleAreaWidth: clampInt(kit.val("doc-opt-adv-style-area-width"), 0, 10, 0),
        advPixelUnit: kit.checked("doc-opt-adv-pixel-unit"),
        advHScrollbar: kit.checked("doc-opt-adv-h-scrollbar"),
        advVScrollbar: kit.checked("doc-opt-adv-v-scrollbar"),
        advVRuler: kit.checked("doc-opt-adv-v-ruler"),
        advOptimizeCharPosition: kit.checked("doc-opt-adv-optimize-char-position"),
        advDisableHwAccel: kit.checked("doc-opt-adv-disable-hw-accel"),
        advDragUpdate: kit.checked("doc-opt-adv-drag-update"),
        advSubpixel: kit.checked("doc-opt-adv-subpixel"),
        advPrintDraft: kit.checked("doc-opt-adv-print-draft"),
        advPrintBackground: kit.checked("doc-opt-adv-print-background"),
        advPrintReverse: kit.checked("doc-opt-adv-print-reverse"),
        advPrintXmlTags: kit.checked("doc-opt-adv-print-xml-tags"),
        advPrintFieldCodes: kit.checked("doc-opt-adv-print-field-codes"),
        advPrintUpdateTracked: kit.checked("doc-opt-adv-print-update-tracked"),
        advPrintFrontDuplex: kit.checked("doc-opt-adv-print-front-duplex"),
        advPrintBackDuplex: kit.checked("doc-opt-adv-print-back-duplex"),
        advScalePaper: kit.checked("doc-opt-adv-scale-paper"),
        advDefaultTray: pick(kit.val("doc-opt-adv-default-tray"), ADV_DEFAULT_TRAYS, DEFAULTS.advDefaultTray),
        advPrintDocScope: pick(kit.val("doc-opt-adv-print-doc-scope"), ADV_DOC_SCOPES, DEFAULTS.advPrintDocScope),
        advPrintPostscript: kit.checked("doc-opt-adv-print-postscript"),
        advPrintFormData: kit.checked("doc-opt-adv-print-form-data"),
        advConfirmSaveTemplate: kit.checked("doc-opt-adv-confirm-save-template"),
        advAlwaysBackup: kit.checked("doc-opt-adv-always-backup"),
        advRemoteCopyUpdate: kit.checked("doc-opt-adv-remote-copy-update"),
        advBackgroundSave: kit.checked("doc-opt-adv-background-save"),
        advFidelityScope: pick(kit.val("doc-opt-adv-fidelity-scope"), ADV_DOC_SCOPES, DEFAULTS.advFidelityScope),
        advSaveFormText: kit.checked("doc-opt-adv-save-form-text"),
        advIncludeLanguage: kit.checked("doc-opt-adv-include-language"),
        advConfirmFormatConvert: kit.checked("doc-opt-adv-confirm-format-convert"),
        advUpdateLinksOpen: kit.checked("doc-opt-adv-update-links-open"),
        advAllowOpenDraft: kit.checked("doc-opt-adv-allow-open-draft"),
        advBackgroundRepaginate: kit.checked("doc-opt-adv-background-repaginate"),
        advShowAddinErrors: kit.checked("doc-opt-adv-show-addin-errors"),
        advMailAddress: cleanStr(kit.val("doc-opt-adv-mail-address"), ADV_MAIL_ADDRESS_MAX, ""),
        advLayoutScope: pick(kit.val("doc-opt-adv-layout-scope"), ADV_DOC_SCOPES, DEFAULTS.advLayoutScope),
        advLayoutSpaceUnderline: kit.checked("doc-opt-adv-layout-space-underline"),
        advLayoutTableLine: kit.checked("doc-opt-adv-layout-table-line"),
        advLayoutBalanceSbcs: kit.checked("doc-opt-adv-layout-balance-sbcs"),
        advLayoutBackslashYen: kit.checked("doc-opt-adv-layout-backslash-yen"),
        advLayoutExactLineCenter: kit.checked("doc-opt-adv-layout-exact-line-center"),
        advLayoutShiftReturnSpacing: kit.checked("doc-opt-adv-layout-shift-return-spacing"),
        advLayoutTrailingSpaceUnderline: kit.checked("doc-opt-adv-layout-trailing-space-underline"),
        advLayoutLineBreakRules: kit.checked("doc-opt-adv-layout-line-break-rules"),
        hiddenRibbonTabs: nextHiddenRibbon,
        ribbonTabOrder: nextRibbonOrder,
        ribbonConfig: nextRibbonConfig,
        customShortcuts: nextShortcuts,
        hiddenQuickCommands: nextHiddenQuick,
        quickCommands: nextQuick,
        showQuickToolbar: kit.checked("doc-opt-quick-show"),
        quickToolbarPosition: kit.val("doc-opt-quick-position") === "below" ? "below" : "above",
        quickShowLabels: kit.checked("doc-opt-quick-labels"),
        quickLabels: nextQuickLabels,
        privacyWarnReview: kit.checked("doc-opt-privacy-warn-review"),
        privacyRemoveOnSave: kit.checked("doc-opt-privacy-remove-save"),
      };
      save();
      applyDocumentLanguage(env.editor, language);
      closeRibbonMenus();
      kit.closeDialog("doc-options-dialog");
      applyDomOptions();
      if (options.a11ySound) playFeedbackSound("confirm");
    });

    return (e, initialTab) => {
      env = e;
      ensureAutoCorrectDialog();
      draftReplacements = (options.autoCorrectReplacements || []).map((pair) => ({ ...pair }));
      selectedReplacement = 0;
      renderReplacementList();
      for (const [checkId, , key] of MARK_SWITCHES) kit.setChecked(checkId, e.editor?.dataset?.[key] === "true");
      kit.setChecked("doc-opt-tab-marks", options.tabMarks);
      kit.setChecked("doc-opt-show-spaces", options.showSpaces);
      kit.setChecked("doc-opt-show-highlight", options.showHighlight);
      kit.setChecked("doc-opt-print-background", options.printBackground);
      kit.setChecked("doc-opt-show-page-gap", options.showPageGap);
      kit.setChecked("doc-opt-show-hidden", options.showHidden);
      kit.setChecked("doc-opt-show-opt-hyphens", options.showOptionalHyphens);
      kit.setChecked("doc-opt-show-anchors", options.showAnchors);
      kit.setChecked("doc-opt-show-opt-breaks", options.showOptionalBreaks);
      kit.setChecked("doc-opt-doc-tooltips", options.docTooltips);
      kit.setChecked("doc-opt-print-drawings", options.printDrawings);
      kit.setChecked("doc-opt-print-hidden", options.printHidden);
      kit.setChecked("doc-opt-print-update-fields", options.printUpdateFields);
      kit.setChecked("doc-opt-print-update-links", options.printUpdateLinks);
      kit.setChecked("doc-opt-print-doc-props", options.printDocProps);
      kit.setVal("doc-opt-user-name", options.userName);
      kit.setVal("doc-opt-user-initials", options.userInitials);
      kit.setChecked("doc-opt-always-use-personal", options.alwaysUsePersonal);
      kit.setSelect("doc-opt-office-background", options.officeBackground);
      kit.setChecked("doc-opt-mini-toolbar", options.miniToolbar);
      kit.setChecked("doc-opt-live-preview", options.livePreview);
      kit.setSelect("doc-opt-theme", host.__CONSORSOFFICE_THEME__?.getMode?.() || "system");
      kit.setChecked("doc-opt-keep-page-color", options.keepPageColor);
      kit.setChecked("doc-opt-ac-quotes", options.autoCorrectQuotes);
      kit.setChecked("doc-opt-ac-arrows", options.autoCorrectArrows);
      kit.setChecked("doc-opt-ac-cap", options.autoCorrectCap);
      kit.setChecked("doc-opt-ac-show-button", options.autoCorrectShowOptionsButton);
      kit.setChecked("doc-opt-ac-two-caps", options.autoCorrectTwoCaps);
      kit.setChecked("doc-opt-ac-table-caps", options.autoCorrectTableCaps);
      kit.setChecked("doc-opt-ac-weekdays", options.autoCorrectWeekdays);
      kit.setChecked("doc-opt-ac-capslock", options.autoCorrectCapsLock);
      kit.setChecked("doc-opt-ac-korean-english", options.autoCorrectKoreanEnglish);
      kit.setChecked("doc-opt-ac-list", options.autoCorrectReplaceList);
      kit.setChecked("doc-opt-ac-ordinals", options.autoCorrectOrdinals);
      kit.setChecked("doc-opt-ac-dashes", options.autoCorrectDashes);
      kit.setChecked("doc-opt-proof-ignore-uppercase", options.proofIgnoreUppercase);
      kit.setChecked("doc-opt-proof-ignore-numbers", options.proofIgnoreNumbers);
      kit.setChecked("doc-opt-proof-ignore-addresses", options.proofIgnoreAddresses);
      kit.setChecked("doc-opt-proof-flag-repeated", options.proofFlagRepeated);
      kit.setChecked("doc-opt-proof-main-wordlist", options.proofMainWordListOnly);
      kit.setChecked("doc-opt-proof-check-typing", options.proofCheckTyping);
      kit.setChecked("doc-opt-proof-mark-grammar", options.proofMarkGrammar);
      kit.setChecked("doc-opt-proof-confused-words", options.proofConfusedWords);
      kit.setChecked("doc-opt-proof-editor-refine", options.proofEditorRefine);
      kit.setChecked("doc-opt-proof-readability", options.proofReadability);
      kit.setSelect("doc-opt-proof-writing-style", options.proofWritingStyle);
      kit.setChecked("doc-opt-proof-hide-current", options.proofHideCurrentDoc);
      kit.setSelect("doc-opt-proof-exception-doc", options.proofExceptionDoc);
      kit.setSelect("doc-opt-save-fmt", options.defaultSaveFormat);
      kit.setVal("doc-opt-autorecover-min", String(options.autoRecoverMinutes));
      kit.setChecked("doc-opt-save-autosave-cloud", options.autoSaveCloud);
      kit.setChecked("doc-opt-save-autorecover-enabled", options.autoRecoverEnabled);
      kit.setChecked("doc-opt-save-keep-recovered", options.keepRecoveredVersion);
      kit.setVal("doc-opt-save-autorecover-path", options.autoRecoverPath);
      kit.setChecked("doc-opt-save-backstage-off", options.backstageOffOnShortcut);
      kit.setChecked("doc-opt-save-show-locations", options.showAdditionalSaveLocations);
      kit.setChecked("doc-opt-save-default-computer", options.defaultSaveToComputer);
      kit.setVal("doc-opt-save-local-path", options.localFilePath);
      kit.setVal("doc-opt-save-template-path", options.templateFilePath);
      kit.setVal("doc-opt-save-server-draft-path", options.serverDraftPath);
      kit.setSelect("doc-opt-save-share-precision", options.sharePrecisionDoc);
      kit.setChecked("doc-opt-save-embed-fonts", options.embedFonts);
      kit.setChecked("doc-opt-save-embed-used", options.embedFontsUsedOnly);
      kit.setChecked("doc-opt-save-embed-no-system", options.embedFontsExcludeSystem);
      kit.setVal("doc-opt-save-cache-days", String(options.cacheDays));
      kit.setChecked("doc-opt-save-cache-delete-on-close", options.cacheDeleteOnClose);
      syncSaveEmbedFonts();
      draftDisplay = [...options.displayLanguages];
      draftAuthoring = [...options.authoringLanguages];
      selectedDisplay = draftDisplay[0] || SYSTEM_DISPLAY;
      selectedAuthoring = draftAuthoring.includes(currentDocLanguage()) ? currentDocLanguage() : (draftAuthoring[0] || "ko-KR");
      kit.note("doc-opt-display-status", "");
      kit.note("doc-opt-authoring-status", "");
      kit.setChecked("doc-opt-a11y-live", options.a11yLiveCheck);
      kit.setChecked("doc-opt-a11y-sound", options.a11ySound);
      kit.setSelect("doc-opt-a11y-sound-scheme", options.a11ySoundScheme);
      syncSoundSchemeDisabled();
      kit.setChecked("doc-opt-a11y-animation", options.a11yAnimation);
      kit.setChecked("doc-opt-a11y-shortcuts", options.a11yScreenTipShortcuts);
      kit.setChecked("doc-opt-a11y-start-screen", options.showStartScreen);
      kit.setChecked("doc-opt-a11y-expand-headings", options.a11yExpandHeadings);
      kit.setSelect("doc-opt-ruler-unit", options.rulerUnit);
      kit.setChecked("doc-opt-drag-edit", options.dragDropEdit);
      kit.setChecked("doc-opt-ctrl-click-link", options.ctrlClickLink);
      kit.setSelect("doc-opt-paste-mode", options.defaultPasteMode);
      kit.setChecked("doc-opt-show-bookmarks", options.showBookmarks);
      kit.setChecked("doc-opt-show-text-bounds", options.showTextBounds);
      kit.setChecked("doc-opt-adv-typing-replaces", options.advTypingReplaces);
      kit.setChecked("doc-opt-adv-select-word", options.advSelectWord);
      kit.setChecked("doc-opt-adv-drawing-canvas", options.advDrawingCanvas);
      kit.setChecked("doc-opt-adv-smart-paragraph", options.advSmartParagraph);
      kit.setChecked("doc-opt-adv-smart-cursor", options.advSmartCursor);
      kit.setChecked("doc-opt-adv-overtype-control", options.advOvertypeControl);
      kit.setChecked("doc-opt-adv-overtype-mode", options.advOvertypeMode);
      kit.setChecked("doc-opt-adv-prompt-update-style", options.advPromptUpdateStyle);
      kit.setChecked("doc-opt-adv-standard-list-style", options.advStandardListStyle);
      kit.setChecked("doc-opt-adv-track-formatting", options.advTrackFormatting);
      kit.setChecked("doc-opt-adv-track-formatting-errors", options.advTrackFormattingErrors);
      kit.setSelect("doc-opt-adv-update-style-match", options.advUpdateStyleMatch);
      kit.setChecked("doc-opt-adv-click-and-type", options.advClickAndType);
      kit.setSelect("doc-opt-adv-default-paragraph-style", options.advDefaultParagraphStyle);
      kit.setChecked("doc-opt-adv-auto-complete", options.advAutoComplete);
      kit.setChecked("doc-opt-adv-no-screenshot-hyperlink", options.advNoScreenshotHyperlink);
      kit.setSelect("doc-opt-adv-paste-same-doc", options.advPasteSameDoc);
      kit.setSelect("doc-opt-adv-paste-cross-doc", options.advPasteCrossDoc);
      kit.setSelect("doc-opt-adv-paste-style-conflict", options.advPasteStyleConflict);
      kit.setSelect("doc-opt-adv-picture-format", options.advPictureFormat);
      kit.setChecked("doc-opt-adv-keep-bullets", options.advKeepBullets);
      kit.setChecked("doc-opt-adv-paste-insert-key", options.advPasteInsertKey);
      kit.setChecked("doc-opt-adv-show-paste-options", options.advShowPasteOptions);
      kit.setChecked("doc-opt-adv-auto-adjust-formatting", options.advAutoAdjustFormatting);
      kit.setSelect("doc-opt-adv-image-scope", options.advImageScope);
      kit.setChecked("doc-opt-adv-discard-edit-data", options.advDiscardEditData);
      kit.setChecked("doc-opt-adv-no-compress", options.advNoCompress);
      kit.setSelect("doc-opt-adv-image-resolution", options.advImageResolution);
      kit.setSelect("doc-opt-adv-chart-scope", options.advChartScope);
      kit.setChecked("doc-opt-adv-chart-properties", options.advChartProperties);
      kit.setChecked("doc-opt-adv-show-bg-print-layout", options.advShowBgPrintLayout);
      kit.setChecked("doc-opt-adv-show-text-wrapped", options.advShowTextWrapped);
      kit.setChecked("doc-opt-adv-picture-placeholders", options.advPicturePlaceholders);
      kit.setChecked("doc-opt-adv-show-drawings", options.advShowDrawings);
      kit.setChecked("doc-opt-adv-show-text-animation", options.advShowTextAnimation);
      kit.setChecked("doc-opt-adv-show-smart-tags", options.advShowSmartTags);
      kit.setChecked("doc-opt-adv-show-crop-marks", options.advShowCropMarks);
      kit.setChecked("doc-opt-adv-show-field-codes", options.advShowFieldCodes);
      kit.setSelect("doc-opt-adv-field-shading", options.advFieldShading);
      kit.setChecked("doc-opt-adv-use-draft-font", options.advUseDraftFont);
      kit.setSelect("doc-opt-adv-draft-font-name", options.advDraftFontName);
      kit.setSelect("doc-opt-adv-draft-font-size", options.advDraftFontSize);
      kit.setChecked("doc-opt-adv-printer-fonts", options.advPrinterFonts);
      kit.setVal("doc-opt-adv-recent-docs", String(options.advRecentDocs));
      kit.setChecked("doc-opt-adv-quick-recent", options.advQuickRecent);
      kit.setVal("doc-opt-adv-quick-recent-count", String(options.advQuickRecentCount));
      kit.setVal("doc-opt-adv-pinned-folders", String(options.advPinnedFolders));
      kit.setVal("doc-opt-adv-style-area-width", String(options.advStyleAreaWidth));
      kit.setChecked("doc-opt-adv-pixel-unit", options.advPixelUnit);
      kit.setChecked("doc-opt-adv-h-scrollbar", options.advHScrollbar);
      kit.setChecked("doc-opt-adv-v-scrollbar", options.advVScrollbar);
      kit.setChecked("doc-opt-adv-v-ruler", options.advVRuler);
      kit.setChecked("doc-opt-adv-optimize-char-position", options.advOptimizeCharPosition);
      kit.setChecked("doc-opt-adv-disable-hw-accel", options.advDisableHwAccel);
      kit.setChecked("doc-opt-adv-drag-update", options.advDragUpdate);
      kit.setChecked("doc-opt-adv-subpixel", options.advSubpixel);
      kit.setChecked("doc-opt-adv-print-draft", options.advPrintDraft);
      kit.setChecked("doc-opt-adv-print-background", options.advPrintBackground);
      kit.setChecked("doc-opt-adv-print-reverse", options.advPrintReverse);
      kit.setChecked("doc-opt-adv-print-xml-tags", options.advPrintXmlTags);
      kit.setChecked("doc-opt-adv-print-field-codes", options.advPrintFieldCodes);
      kit.setChecked("doc-opt-adv-print-update-tracked", options.advPrintUpdateTracked);
      kit.setChecked("doc-opt-adv-print-front-duplex", options.advPrintFrontDuplex);
      kit.setChecked("doc-opt-adv-print-back-duplex", options.advPrintBackDuplex);
      kit.setChecked("doc-opt-adv-scale-paper", options.advScalePaper);
      kit.setSelect("doc-opt-adv-default-tray", options.advDefaultTray);
      kit.setSelect("doc-opt-adv-print-doc-scope", options.advPrintDocScope);
      kit.setChecked("doc-opt-adv-print-postscript", options.advPrintPostscript);
      kit.setChecked("doc-opt-adv-print-form-data", options.advPrintFormData);
      kit.setChecked("doc-opt-adv-confirm-save-template", options.advConfirmSaveTemplate);
      kit.setChecked("doc-opt-adv-always-backup", options.advAlwaysBackup);
      kit.setChecked("doc-opt-adv-remote-copy-update", options.advRemoteCopyUpdate);
      kit.setChecked("doc-opt-adv-background-save", options.advBackgroundSave);
      kit.setSelect("doc-opt-adv-fidelity-scope", options.advFidelityScope);
      kit.setChecked("doc-opt-adv-save-form-text", options.advSaveFormText);
      kit.setChecked("doc-opt-adv-include-language", options.advIncludeLanguage);
      kit.setChecked("doc-opt-adv-confirm-format-convert", options.advConfirmFormatConvert);
      kit.setChecked("doc-opt-adv-update-links-open", options.advUpdateLinksOpen);
      kit.setChecked("doc-opt-adv-allow-open-draft", options.advAllowOpenDraft);
      kit.setChecked("doc-opt-adv-background-repaginate", options.advBackgroundRepaginate);
      kit.setChecked("doc-opt-adv-show-addin-errors", options.advShowAddinErrors);
      kit.setVal("doc-opt-adv-mail-address", options.advMailAddress);
      kit.setSelect("doc-opt-adv-layout-scope", options.advLayoutScope);
      kit.setChecked("doc-opt-adv-layout-space-underline", options.advLayoutSpaceUnderline);
      kit.setChecked("doc-opt-adv-layout-table-line", options.advLayoutTableLine);
      kit.setChecked("doc-opt-adv-layout-balance-sbcs", options.advLayoutBalanceSbcs);
      kit.setChecked("doc-opt-adv-layout-backslash-yen", options.advLayoutBackslashYen);
      kit.setChecked("doc-opt-adv-layout-exact-line-center", options.advLayoutExactLineCenter);
      kit.setChecked("doc-opt-adv-layout-shift-return-spacing", options.advLayoutShiftReturnSpacing);
      kit.setChecked("doc-opt-adv-layout-trailing-space-underline", options.advLayoutTrailingSpaceUnderline);
      kit.setChecked("doc-opt-adv-layout-line-break-rules", options.advLayoutLineBreakRules);
      const ribbonApi = rc();
      draftRibbonConfig = ribbonApi
        ? ribbonApi.cloneConfig(options.ribbonConfig || ribbonApi.normalizeConfig(null, options.ribbonTabOrder, options.hiddenRibbonTabs))
        : makeDefaultRibbonDraft();
      draftShortcuts = ribbonApi ? ribbonApi.cleanShortcuts(options.customShortcuts) : {};
      draftCmdFilter = "popular";
      draftTabFilter = "main";
      kit.setSelect("doc-opt-ribbon-cmd-filter", "popular");
      kit.setSelect("doc-opt-ribbon-tab-filter", "main");
      selectedTreeNode = { type: "tab", tabId: draftRibbonConfig.tabs[0]?.id || RIBBON_TABS[0], groupId: "", cmdEntryId: "" };
      setRibbonStatus("");
      renderRibbonCommands();
      renderRibbonTree();
      draftQuickActive = cleanQuickList(options.quickCommands);
      draftQuickFilter = "popular";
      draftQuickLabels = cleanQuickLabels(options.quickLabels);
      selectedQuickAvail = draftQuickActive.find((k) => k !== QUICK_SEPARATOR) || "";
      selectedQuickActive = draftQuickActive[0] || "";
      kit.setSelect("doc-opt-quick-filter", draftQuickFilter);
      kit.setChecked("doc-opt-quick-show", options.showQuickToolbar);
      kit.setSelect("doc-opt-quick-position", options.quickToolbarPosition === "below" ? "below" : "above");
      kit.setChecked("doc-opt-quick-labels", options.quickShowLabels === true);
      setQuickStatus("");
      renderQuickDual();
      kit.setChecked("doc-opt-privacy-warn-review", options.privacyWarnReview);
      kit.setChecked("doc-opt-privacy-remove-save", options.privacyRemoveOnSave);
      syncAdvMirrors();
      const addinsManage = document.getElementById("doc-opt-addins-manage");
      kit.setSelect("doc-opt-addins-manage", addinsManage?.querySelector("option")?.value || "com");
      activateTab(initialTab || "general");
      kit.openDialog("doc-options-dialog");
      renderLanguageLists();
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, document.getElementById("doc-options-dialog"));
      bindTrustCenter();
    };
  }

  function bindTrustCenter() {
    const doc = host.document;
    const btn = doc?.getElementById?.("btn-doc-opt-privacy-check");
    if (!doc || !btn || doc.__eoTrustCenterBound) return;
    doc.__eoTrustCenterBound = true;
    btn.addEventListener?.("click", () => {
      host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc)?.closeDialog?.("doc-options-dialog");
      void host.__CONSORSOFFICE_LAYOUT_LINT__?.open?.();
    });
  }

  // 언어 탭의 문서 교정 언어: 지금 문서의 `eoWordMeta.language`에 기록하고 저장 왕복에 실린다.
  function applyDocumentLanguage(editor, language) {
    const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;
    if (!editor || !meta || !DOC_LANGUAGES.includes(language)) return false;
    const settings = meta.readWordMeta(editor.dataset?.eoWordMeta);
    if (settings.language === language) return false;
    settings.language = language;
    const packed = meta.packWordMeta(settings);
    if (packed) editor.dataset.eoWordMeta = packed;
    else delete editor.dataset.eoWordMeta;
    const lang = host.document?.getElementById?.("status-doc-language");
    if (lang) lang.textContent = languageLabel(language);
    return true;
  }

  load();
  installDocTooltips();
  installInlineMarksListeners();
  applyDomOptions();

  // 사용자 지정 바로 가기 키 전역 디스패처 (PD-1143): DOC 편집 화면에서만 동작하며 모달 대화상자가 열려 있으면 양보한다.
  if (host.document?.addEventListener) {
    host.document.addEventListener("keydown", (ev) => {
      const ribbonApi = rc();
      if (!ribbonApi || !options.customShortcuts || Object.keys(options.customShortcuts).length === 0) return;
      const doc = host.document;
      const app = doc.getElementById?.("app");
      if (app?.dataset?.module !== "DOC") return;
      if (doc.querySelector?.("dialog[open]")) return;
      const combo = ribbonApi.formatShortcutEvent(ev);
      if (!combo) return;
      for (const [cmdId, assigned] of Object.entries(options.customShortcuts)) {
        if (assigned === combo) {
          ev.preventDefault?.();
          ribbonApi.invokeCommand(doc, host, cmdId);
          return;
        }
      }
    });
  }

  function exportCustomizationJson() {
    const ribbonApi = rc();
    if (!ribbonApi) return "";
    return ribbonApi.exportPayload(
      options.ribbonConfig || ribbonApi.createDefaultConfig(),
      options.quickCommands,
      options.showQuickToolbar,
      options.customShortcuts,
      {
        quickToolbarPosition: options.quickToolbarPosition,
        quickShowLabels: options.quickShowLabels,
        quickLabels: options.quickLabels,
      },
    );
  }

  function importCustomizationJson(rawText) {
    const ribbonApi = rc();
    if (!ribbonApi) return { ok: false, error: "가져오기 모듈을 찾을 수 없습니다" };
    const parsed = ribbonApi.parseImportPayload(rawText);
    if (!parsed.ok) return parsed;
    const nextQuick = Array.isArray(parsed.quickCommands)
      ? cleanQuickList(parsed.quickCommands)
      : options.quickCommands;
    const rawLabels = parsed.quickLabels && typeof parsed.quickLabels === "object"
      ? cleanQuickLabels(parsed.quickLabels)
      : options.quickLabels;
    const nextLabels = {};
    for (const [key, label] of Object.entries(rawLabels || {})) {
      if (nextQuick.includes(key)) nextLabels[key] = label;
    }
    options = {
      ...options,
      ribbonConfig: parsed.ribbon,
      hiddenRibbonTabs: ribbonApi.deriveHiddenTabs(parsed.ribbon),
      ribbonTabOrder: ribbonApi.deriveTabOrder(parsed.ribbon),
      quickCommands: nextQuick,
      hiddenQuickCommands: DEFAULT_QUICK_COMMANDS.filter((k) => !nextQuick.includes(k)),
      showQuickToolbar: typeof parsed.showQuickToolbar === "boolean" ? parsed.showQuickToolbar : options.showQuickToolbar,
      quickToolbarPosition: parsed.quickToolbarPosition === "above" || parsed.quickToolbarPosition === "below"
        ? parsed.quickToolbarPosition
        : options.quickToolbarPosition,
      quickShowLabels: typeof parsed.quickShowLabels === "boolean" ? parsed.quickShowLabels : options.quickShowLabels,
      quickLabels: nextLabels,
      customShortcuts: parsed.customShortcuts || {},
    };
    save();
    applyDomOptions();
    return { ok: true };
  }

  // 작업 완료 후 소리로 알림 (PD-1136): pure offline Web Audio tone (`modern`: soft sine chime, `classic`: crisp triangle beep).
  // 작업 완료 후 소리로 알림 (PD-1136, PD-1147): pure offline Web Audio tone (`modern`: soft sine chime, `classic`: crisp triangle beep).
  let audioCtx = null;
  function playFeedbackTone(kind = "complete", scheme = "modern") {
    const AudioCtor = host.AudioContext || host.webkitAudioContext;
    if (typeof AudioCtor !== "function") return true;
    try {
      audioCtx ??= new AudioCtor();
      if (audioCtx.state === "suspended") void audioCtx.resume?.();
      const now = audioCtx.currentTime || 0;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const isClassic = scheme === "classic";
      osc.type = isClassic ? "triangle" : "sine";
      const baseFreq = kind === "warn" ? 392 : isClassic ? 880 : 523.25;
      osc.frequency.setValueAtTime(baseFreq, now);
      if (!isClassic && kind !== "warn") osc.frequency.setValueAtTime(659.25, now + 0.035);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + (isClassic ? 0.055 : 0.08));
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + (isClassic ? 0.06 : 0.085));
      return true;
    } catch {
      return false;
    }
  }

  function playFeedbackSound(kind = "complete") {
    if (!options.a11ySound) return false;
    return playFeedbackTone(kind, options.a11ySoundScheme);
  }

  function languageLabel(code) {
    return LANGUAGE_NAMES[DOC_LANGUAGES.includes(code) ? code : options.defaultLanguage] || LANGUAGE_NAMES["ko-KR"];
  }

  function setTabMarks(shown) {
    if (typeof shown !== "boolean") return options.tabMarks;
    options = { ...options, tabMarks: shown };
    save();
    applyDomOptions();
    return options.tabMarks;
  }

  function setShowSpaces(shown) {
    if (typeof shown !== "boolean") return options.showSpaces;
    options = { ...options, showSpaces: shown };
    save();
    applyDomOptions();
    return options.showSpaces;
  }

  function setShowAnchors(shown) {
    if (typeof shown !== "boolean") return options.showAnchors;
    options = { ...options, showAnchors: shown };
    save();
    applyDomOptions();
    return options.showAnchors;
  }

  let open = null;
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("doc-options", (env) => {
    open ??= install(env);
    open(env);
  });
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("doc-options-ribbon", (env) => {
    open ??= install(env);
    open(env, "ribbon");
  });

  host.__CONSORSOFFICE_DOC_OPTIONS__ = {
    printBackground: () => options.printBackground,
    savePdfField: () => (options.printBackground ? { pdf: { printBackground: true } } : {}),
    getAll: () => ({ ...options }),
    userName: () => options.userName,
    userInitials: () => options.userInitials,
    alwaysUsePersonal: () => options.alwaysUsePersonal,
    officeBackground: () => options.officeBackground,
    miniToolbar: () => options.miniToolbar,
    livePreview: () => options.livePreview,
    keepPageColor: () => options.keepPageColor,
    autoRecoverMinutes: () => options.autoRecoverMinutes,
    defaultSaveFormat: () => options.defaultSaveFormat,
    autoSaveCloud: () => options.autoSaveCloud,
    autoRecoverEnabled: () => options.autoRecoverEnabled,
    keepRecoveredVersion: () => options.keepRecoveredVersion,
    autoRecoverPath: () => options.autoRecoverPath,
    backstageOffOnShortcut: () => options.backstageOffOnShortcut,
    showAdditionalSaveLocations: () => options.showAdditionalSaveLocations,
    defaultSaveToComputer: () => options.defaultSaveToComputer,
    localFilePath: () => options.localFilePath,
    templateFilePath: () => options.templateFilePath,
    serverDraftPath: () => options.serverDraftPath,
    sharePrecisionDoc: () => options.sharePrecisionDoc,
    embedFonts: () => options.embedFonts,
    embedFontsUsedOnly: () => options.embedFontsUsedOnly,
    embedFontsExcludeSystem: () => options.embedFontsExcludeSystem,
    cacheDays: () => options.cacheDays,
    cacheDeleteOnClose: () => options.cacheDeleteOnClose,
    clearCachedFiles: clearCachedRecoveries,
    rulerUnit: () => options.rulerUnit,
    dragDropEdit: () => options.dragDropEdit,
    ctrlClickLink: () => options.ctrlClickLink,
    defaultPasteMode: () => options.defaultPasteMode,
    showBookmarks: () => options.showBookmarks,
    showTextBounds: () => options.showTextBounds,
    advTypingReplaces: () => options.advTypingReplaces,
    advSelectWord: () => options.advSelectWord,
    advDrawingCanvas: () => options.advDrawingCanvas,
    advSmartParagraph: () => options.advSmartParagraph,
    advSmartCursor: () => options.advSmartCursor,
    advOvertypeControl: () => options.advOvertypeControl,
    advOvertypeMode: () => options.advOvertypeMode,
    advPromptUpdateStyle: () => options.advPromptUpdateStyle,
    advStandardListStyle: () => options.advStandardListStyle,
    advTrackFormatting: () => options.advTrackFormatting,
    advTrackFormattingErrors: () => options.advTrackFormattingErrors,
    advUpdateStyleMatch: () => options.advUpdateStyleMatch,
    advClickAndType: () => options.advClickAndType,
    advDefaultParagraphStyle: () => options.advDefaultParagraphStyle,
    advAutoComplete: () => options.advAutoComplete,
    advNoScreenshotHyperlink: () => options.advNoScreenshotHyperlink,
    advPasteSameDoc: () => options.advPasteSameDoc,
    advPasteCrossDoc: () => options.advPasteCrossDoc,
    advPasteStyleConflict: () => options.advPasteStyleConflict,
    advPictureFormat: () => options.advPictureFormat,
    advKeepBullets: () => options.advKeepBullets,
    advPasteInsertKey: () => options.advPasteInsertKey,
    advShowPasteOptions: () => options.advShowPasteOptions,
    advAutoAdjustFormatting: () => options.advAutoAdjustFormatting,
    advImageScope: () => options.advImageScope,
    advDiscardEditData: () => options.advDiscardEditData,
    advNoCompress: () => options.advNoCompress,
    advImageResolution: () => options.advImageResolution,
    advChartScope: () => options.advChartScope,
    advChartProperties: () => options.advChartProperties,
    advShowBgPrintLayout: () => options.advShowBgPrintLayout,
    advShowTextWrapped: () => options.advShowTextWrapped,
    advPicturePlaceholders: () => options.advPicturePlaceholders,
    advShowDrawings: () => options.advShowDrawings,
    advShowTextAnimation: () => options.advShowTextAnimation,
    advShowSmartTags: () => options.advShowSmartTags,
    advShowCropMarks: () => options.advShowCropMarks,
    advShowFieldCodes: () => options.advShowFieldCodes,
    advFieldShading: () => options.advFieldShading,
    advUseDraftFont: () => options.advUseDraftFont,
    advDraftFontName: () => options.advDraftFontName,
    advDraftFontSize: () => options.advDraftFontSize,
    advPrinterFonts: () => options.advPrinterFonts,
    advRecentDocs: () => options.advRecentDocs,
    advQuickRecent: () => options.advQuickRecent,
    advQuickRecentCount: () => options.advQuickRecentCount,
    advPinnedFolders: () => options.advPinnedFolders,
    advStyleAreaWidth: () => options.advStyleAreaWidth,
    advPixelUnit: () => options.advPixelUnit,
    advHScrollbar: () => options.advHScrollbar,
    advVScrollbar: () => options.advVScrollbar,
    advVRuler: () => options.advVRuler,
    advOptimizeCharPosition: () => options.advOptimizeCharPosition,
    advDisableHwAccel: () => options.advDisableHwAccel,
    advDragUpdate: () => options.advDragUpdate,
    advSubpixel: () => options.advSubpixel,
    advPrintDraft: () => options.advPrintDraft,
    advPrintBackground: () => options.advPrintBackground,
    advPrintReverse: () => options.advPrintReverse,
    advPrintXmlTags: () => options.advPrintXmlTags,
    advPrintFieldCodes: () => options.advPrintFieldCodes,
    advPrintUpdateTracked: () => options.advPrintUpdateTracked,
    advPrintFrontDuplex: () => options.advPrintFrontDuplex,
    advPrintBackDuplex: () => options.advPrintBackDuplex,
    advScalePaper: () => options.advScalePaper,
    advDefaultTray: () => options.advDefaultTray,
    advPrintDocScope: () => options.advPrintDocScope,
    advPrintPostscript: () => options.advPrintPostscript,
    advPrintFormData: () => options.advPrintFormData,
    advConfirmSaveTemplate: () => options.advConfirmSaveTemplate,
    advAlwaysBackup: () => options.advAlwaysBackup,
    advRemoteCopyUpdate: () => options.advRemoteCopyUpdate,
    advBackgroundSave: () => options.advBackgroundSave,
    advFidelityScope: () => options.advFidelityScope,
    advSaveFormText: () => options.advSaveFormText,
    advIncludeLanguage: () => options.advIncludeLanguage,
    advConfirmFormatConvert: () => options.advConfirmFormatConvert,
    advUpdateLinksOpen: () => options.advUpdateLinksOpen,
    advAllowOpenDraft: () => options.advAllowOpenDraft,
    advBackgroundRepaginate: () => options.advBackgroundRepaginate,
    advShowAddinErrors: () => options.advShowAddinErrors,
    advMailAddress: () => options.advMailAddress,
    advLayoutScope: () => options.advLayoutScope,
    advLayoutSpaceUnderline: () => options.advLayoutSpaceUnderline,
    advLayoutTableLine: () => options.advLayoutTableLine,
    advLayoutBalanceSbcs: () => options.advLayoutBalanceSbcs,
    advLayoutBackslashYen: () => options.advLayoutBackslashYen,
    advLayoutExactLineCenter: () => options.advLayoutExactLineCenter,
    advLayoutShiftReturnSpacing: () => options.advLayoutShiftReturnSpacing,
    advLayoutTrailingSpaceUnderline: () => options.advLayoutTrailingSpaceUnderline,
    advLayoutLineBreakRules: () => options.advLayoutLineBreakRules,
    tabMarks: () => options.tabMarks,
    showSpaces: () => options.showSpaces,
    showHighlight: () => options.showHighlight,
    showPageGap: () => options.showPageGap,
    showHidden: () => options.showHidden,
    showOptionalHyphens: () => options.showOptionalHyphens,
    showAnchors: () => options.showAnchors,
    showOptionalBreaks: () => options.showOptionalBreaks,
    docTooltips: () => options.docTooltips,
    printDrawings: () => options.printDrawings,
    printHidden: () => options.printHidden,
    printUpdateFields: () => options.printUpdateFields,
    printUpdateLinks: () => options.printUpdateLinks,
    printDocProps: () => options.printDocProps,
    defaultLanguage: () => options.defaultLanguage,
    displayLanguages: () => [...options.displayLanguages],
    authoringLanguages: () => [...options.authoringLanguages],
    languageLabel,
    a11yLiveCheck: () => options.a11yLiveCheck,
    a11ySound: () => options.a11ySound,
    a11ySoundScheme: () => options.a11ySoundScheme,
    a11yAnimation: () => options.a11yAnimation,
    a11yScreenTipShortcuts: () => options.a11yScreenTipShortcuts,
    showStartScreen: () => options.showStartScreen,
    a11yExpandHeadings: () => options.a11yExpandHeadings,
    playFeedbackSound,
    playFeedbackTone,
    hiddenRibbonTabs: () => [...options.hiddenRibbonTabs],
    ribbonTabOrder: () => [...options.ribbonTabOrder],
    ribbonConfig: () => (rc() && options.ribbonConfig ? rc().cloneConfig(options.ribbonConfig) : null),
    customShortcuts: () => ({ ...(options.customShortcuts || {}) }),
    exportCustomizationJson,
    importCustomizationJson,
    hiddenQuickCommands: () => [...options.hiddenQuickCommands],
    quickCommands: () => [...options.quickCommands],
    showQuickToolbar: () => options.showQuickToolbar,
    quickToolbarPosition: () => options.quickToolbarPosition,
    quickShowLabels: () => options.quickShowLabels,
    quickLabels: () => ({ ...(options.quickLabels || {}) }),
    quickMeta: (key) => quickMetaOf(key),
    privacyWarnReview: () => options.privacyWarnReview,
    privacyRemoveOnSave: () => options.privacyRemoveOnSave,
    setTabMarks,
    setShowSpaces,
    setShowAnchors,
    refreshInlineMarks: renderInlineMarksOverlay,
    autoCorrectText,
    autoCorrectAtCaret,
    autoCorrectQuotes: () => options.autoCorrectQuotes,
    autoCorrectArrows: () => options.autoCorrectArrows,
    autoCorrectCap: () => options.autoCorrectCap,
    autoCorrectTwoCaps: () => options.autoCorrectTwoCaps,
    autoCorrectWeekdays: () => options.autoCorrectWeekdays,
    autoCorrectCapsLock: () => options.autoCorrectCapsLock,
    autoCorrectReplaceList: () => options.autoCorrectReplaceList,
    autoCorrectReplacements: () => (options.autoCorrectReplacements || []).map((pair) => ({ ...pair })),
    proofIgnoreUppercase: () => options.proofIgnoreUppercase,
    proofIgnoreNumbers: () => options.proofIgnoreNumbers,
    proofIgnoreAddresses: () => options.proofIgnoreAddresses,
    proofFlagRepeated: () => options.proofFlagRepeated,
    proofMainWordListOnly: () => options.proofMainWordListOnly,
    proofCheckTyping: () => options.proofCheckTyping,
    proofMarkGrammar: () => options.proofMarkGrammar,
    proofConfusedWords: () => options.proofConfusedWords,
    proofEditorRefine: () => options.proofEditorRefine,
    proofReadability: () => options.proofReadability,
    proofWritingStyle: () => options.proofWritingStyle,
    proofHideCurrentDoc: () => options.proofHideCurrentDoc,
    proofExceptionDoc: () => options.proofExceptionDoc,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
