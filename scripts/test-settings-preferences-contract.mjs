import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// Settings and preference storage contract across DOC/SHEET/SLIDE/HWP/PDF/BASE/BOARD:
// corrupt, empty and oversized values fail closed to defaults, unknown keys are dropped,
// current storage keys stay version-bounded without legacy migration, and docs match the code.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const read = (rel) => readText(path.join(REPO, rel));
const uiPath = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);
const loadUi = (name, env) => loadUiModule(uiPath(name), env);
const sortedKeys = (obj) => Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const DOC_OPTIONS_KEY = "consorsoffice.doc-options";
const SHEET_OPTIONS_KEY = "consorsoffice.sheet-options";
const SLIDE_OPTIONS_KEY = "consorsoffice.slide-options";
const DOC_REVIEW_KEY = "consorsoffice.doc-review";
const DOC_THEME_KEY = "consorsoffice.doc-default-theme";

const DOC_DEFAULTS = {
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
  userName: "작성자",
  userInitials: "",
  alwaysUsePersonal: false,
  officeBackground: "clouds",
  miniToolbar: true,
  livePreview: true,
  keepPageColor: false,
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
  autoCorrectReplacements: [
    { from: "(c)", to: "\u00A9" },
    { from: "(r)", to: "\u00AE" },
    { from: "(tm)", to: "\u2122" },
  ],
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
  defaultLanguage: "ko-KR",
  displayLanguages: ["system", "ko-KR"],
  authoringLanguages: ["ko-KR", "en-US"],
  a11yLiveCheck: false,
  a11ySound: false,
  a11ySoundScheme: "modern",
  a11yAnimation: true,
  a11yScreenTipShortcuts: true,
  showStartScreen: true,
  a11yExpandHeadings: false,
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
  hiddenRibbonTabs: [],
  ribbonTabOrder: ["home", "insert", "design", "layout", "reference", "review", "view", "pen", "ai"],
  ribbonConfig: null,
  customShortcuts: {},
  hiddenQuickCommands: [],
  quickCommands: ["new", "open", "save", "undo", "redo", "print"],
  showQuickToolbar: true,
  quickToolbarPosition: "above",
  quickShowLabels: false,
  quickLabels: {},
  privacyWarnReview: false,
  privacyRemoveOnSave: false,
};

const SHEET_DEFAULTS = {
  defaultFontSizePt: 11,
  newSheetCount: 1,
  userName: "",
  calcMode: "auto",
  calcOnSave: true,
  calcIterate: false,
  calcIterateCount: 100,
  calcIterateDelta: 0.001,
  r1c1: false,
  formulaAutocomplete: true,
  useTableNames: true,
  useGetPivotData: true,
  suggestLegacyFormulas: true,
  backgroundErrorCheck: true,
  errorIndicatorColor: "#007c00",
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
  pivotDefaultSubtotals: "top",
  pivotDefaultIncludeFiltered: false,
  pivotDefaultGrandTotals: "rowsAndColumns",
  pivotDefaultReportLayout: "compact",
  pivotDefaultRepeatLabels: false,
  pivotDefaultBlankRows: false,
  enterMoveDir: "down",
  showGridlines: true,
  showZeros: true,
  autoRecoverMinutes: 10,
  defaultSaveFormat: "xlsx",
  a11yLiveCheck: false,
  a11ySound: false,
  a11ySoundScheme: "modern",
  a11yAnimation: true,
  showFunctionScreenTips: true,
  showStartScreen: true,
  miniToolbar: true,
  quickAnalysis: true,
  livePreview: true,
  showQuickToolbar: true,
  quickToolbarPosition: "above",
  quickCommands: ["new", "open", "save", "undo", "redo", "print"],
  hiddenQuickCommands: [],
  ribbonCustomization: null,
  autoCorrectShowOptionsButton: true,
  autoCorrectTwoCaps: true,
  autoCorrectCap: true,
  autoCorrectWeekdays: true,
  autoCorrectCapsLock: true,
  autoCorrectKoreanEnglish: false,
  autoCorrectReplaceList: true,
  autoCorrectReplacements: [
    { from: "(c)", to: "©" },
    { from: "(e)", to: "€" },
    { from: "(ks)", to: "㉿" },
    { from: "(r)", to: "®" },
    { from: "(tel)", to: "☎" },
  ],
  autoFormatHyperlinks: true,
  autoFormatTableRows: true,
  autoFormatCalcColumns: true,
  proofIgnoreUppercase: true,
  proofIgnoreNumbers: true,
  proofIgnoreAddresses: true,
  proofFlagRepeated: true,
  proofMainWordListOnly: false,
  proofLanguage: "ko-KR",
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
  customLists: [],
};

const SLIDE_DEFAULTS = {
  userName: "",
  userInitials: "",
  defaultAspect: "16:9",
  defaultSaveFormat: "pptx",
  autoRecoverMinutes: 10,
  endWithBlackSlide: false,
  maxUndoSteps: 100,
  snapToGuides: true,
  skipTransitionOnBack: false,
  a11yLiveCheck: false,
  a11ySound: false,
  a11ySoundScheme: "modern",
  a11yScreenTipShortcuts: true,
  showStartScreen: true,
  miniToolbar: true,
  livePreview: true,
  showQuickToolbar: true,
  quickToolbarPosition: "above",
  quickCommands: ["new", "open", "save", "undo", "redo", "print"],
  hiddenQuickCommands: [],
  ribbonCustomization: null,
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
  autoCorrectShowOptionsButton: true,
  autoCorrectTwoCaps: true,
  autoCorrectCap: true,
  autoCorrectWeekdays: true,
  autoCorrectCapsLock: true,
  autoCorrectKoreanEnglish: false,
  autoCorrectReplaceList: true,
  autoCorrectReplacements: [
    { from: "(c)", to: "\u00A9" },
    { from: "(e)", to: "\u20AC" },
    { from: "(ks)", to: "\u327F" },
    { from: "(r)", to: "\u00AE" },
    { from: "(tel)", to: "\u260E" },
  ],
  autoFormatHyperlinks: true,
  autoFormatTableRows: true,
  autoFormatCalcColumns: true,
  proofIgnoreUppercase: true,
  proofIgnoreNumbers: true,
  proofIgnoreAddresses: true,
  proofFlagRepeated: true,
  proofMainWordListOnly: false,
  proofCheckTyping: false,
  proofHideErrors: true,
  proofConfusedWords: false,
  proofMarkGrammar: true,
};

function fakeDocument() {
  const root = { dataset: {} };
  return {
    documentElement: { ...root, addEventListener() {} },
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    dispatchEvent() {},
    createElement: () => ({
      dataset: {},
      style: {},
      classList: { toggle() {} },
      setAttribute() {},
      addEventListener() {},
      appendChild() {},
      replaceChildren() {},
      textContent: "",
    }),
  };
}

function loadDocOptions(storage) {
  const env = { localStorage: storage, document: fakeDocument() };
  loadUi("doc-options.js", env);
  return { env, api: env.__CONSORSOFFICE_DOC_OPTIONS__, storage };
}

function loadOfficeOptions(storage) {
  const env = { localStorage: storage };
  loadUi("office-options.js", env);
  return { env, api: env.__CONSORSOFFICE_OFFICE_OPTIONS__, storage };
}

test("DOC options reject corrupt, empty, oversized and unknown values and fall back to defaults", () => {
  const invalidCases = [
    undefined,
    "{not json",
    "null",
    "[]",
    JSON.stringify({
      tabMarks: "yes",
      showHighlight: 0,
      printBackground: "true",
      userName: { bad: true },
      userInitials: ["HK"],
      miniToolbar: 0,
      autoCorrectQuotes: "true",
      autoCorrectArrows: 1,
      autoCorrectCap: null,
      defaultSaveFormat: "exe",
      autoRecoverMinutes: [5],
      rulerUnit: "px",
      dragDropEdit: "no",
      defaultPasteMode: "html",
      displayLanguages: ["xx-XX", "yy-ZZ"],
      authoringLanguages: ["xx-XX"],
      orphanOption: "drop me",
    }),
    JSON.stringify({ userName: "가".repeat(65), userInitials: "A".repeat(17), autoRecoverMinutes: true }),
    JSON.stringify({ userName: "제어\u0000문자", userInitials: "H\u009fK" }),
  ];
  for (const raw of invalidCases) {
    const storage = createMemoryStorage(raw === undefined ? {} : { [DOC_OPTIONS_KEY]: raw });
    const { api } = loadDocOptions(storage);
    const got = api.getAll();
    if (raw === JSON.stringify({ userName: "제어\u0000문자", userInitials: "H\u009fK" })) {
      assert.equal(got.userName, "제어문자");
      assert.equal(got.userInitials, "HK");
    } else {
      assert.deepEqual(got, DOC_DEFAULTS, `raw=${String(raw)}`);
    }
    assert.equal(Object.hasOwn(got, "orphanOption"), false);
  }

  const valid = {
    tabMarks: true,
    showSpaces: true,
    showHighlight: false,
    printBackground: true,
    showPageGap: false,
    showHidden: false,
    showOptionalHyphens: true,
    showAnchors: true,
    showOptionalBreaks: true,
    docTooltips: false,
    printDrawings: false,
    printHidden: true,
    printUpdateFields: true,
    printUpdateLinks: true,
    printDocProps: true,
    userName: " 홍길동 ",
    userInitials: "HK",
    alwaysUsePersonal: true,
    officeBackground: "none",
    miniToolbar: false,
    livePreview: false,
    keepPageColor: true,
    autoCorrectQuotes: true,
    autoCorrectArrows: true,
    autoCorrectCap: true,
    autoCorrectShowOptionsButton: false,
    autoCorrectTwoCaps: false,
    autoCorrectTableCaps: false,
    autoCorrectWeekdays: false,
    autoCorrectCapsLock: false,
    autoCorrectKoreanEnglish: false,
    autoCorrectReplaceList: false,
    autoCorrectReplacements: [{ from: "x", to: "y" }],
    autoCorrectOrdinals: false,
    autoCorrectDashes: false,
    proofIgnoreUppercase: false,
    proofIgnoreNumbers: false,
    proofIgnoreAddresses: false,
    proofFlagRepeated: false,
    proofMainWordListOnly: true,
    proofCheckTyping: false,
    proofMarkGrammar: false,
    proofConfusedWords: false,
    proofEditorRefine: false,
    proofReadability: true,
    proofWritingStyle: "grammar",
    proofHideCurrentDoc: true,
    proofExceptionDoc: "doc-2",
    defaultSaveFormat: "odt",
    autoRecoverMinutes: 120,
    autoSaveCloud: false,
    autoRecoverEnabled: false,
    keepRecoveredVersion: false,
    autoRecoverPath: "D:\\Recovery\\",
    backstageOffOnShortcut: true,
    showAdditionalSaveLocations: false,
    defaultSaveToComputer: true,
    localFilePath: "E:\\Docs\\",
    templateFilePath: "F:\\Templates\\",
    serverDraftPath: "G:\\Draft\\",
    sharePrecisionDoc: "current",
    embedFonts: true,
    embedFontsUsedOnly: true,
    embedFontsExcludeSystem: false,
    cacheDays: 365,
    cacheDeleteOnClose: true,
    defaultLanguage: "en-US",
    displayLanguages: ["system", "ko-KR", "en-US"],
    authoringLanguages: ["en-US", "ko-KR"],
    a11yLiveCheck: true,
    a11ySound: true,
    a11ySoundScheme: "classic",
    a11yAnimation: false,
    a11yScreenTipShortcuts: false,
    showStartScreen: false,
    a11yExpandHeadings: true,
    rulerUnit: "in",
    dragDropEdit: false,
    ctrlClickLink: false,
    defaultPasteMode: "text",
    showBookmarks: true,
    showTextBounds: true,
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
    hiddenRibbonTabs: ["design", "pen"],
    ribbonTabOrder: ["insert", "home", "design", "layout", "reference", "review", "view", "pen", "ai"],
    ribbonConfig: null,
    customShortcuts: {},
    hiddenQuickCommands: ["print"],
    quickCommands: ["new", "open", "save", "undo", "redo", "cut"],
    showQuickToolbar: false,
    quickToolbarPosition: "above",
    quickShowLabels: false,
    quickLabels: {},
    privacyWarnReview: true,
    privacyRemoveOnSave: true,
  };
  const storage = createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({ ...valid, userName: "홍길동", orphanOption: "old" }),
  });
  const { api, env } = loadDocOptions(storage);
  assert.deepEqual(api.getAll(), { ...valid, userName: "홍길동" });
  assert.equal(api.setTabMarks(false), false);
  assert.equal(env.document.documentElement.dataset.eoShowTabMarks, "false");
  const saved = JSON.parse(storage.getItem(DOC_OPTIONS_KEY));
  assert.deepEqual(sortedKeys(saved), sortedKeys(DOC_DEFAULTS), "saving drops unknown keys");
  assert.equal(saved.tabMarks, false);

  const blocked = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("full"); },
  };
  const blockedRun = loadDocOptions(blocked);
  assert.deepEqual(blockedRun.api.getAll(), DOC_DEFAULTS);
  assert.equal(blockedRun.api.setTabMarks(true), true, "a blocked store still keeps the choice in this window");
});

test("SHEET and SLIDE options validate bounds, reject corrupt values and stay within DOC/SHEET/SLIDE boundaries", () => {
  for (const raw of [undefined, "{bad", "null", "[]"]) {
    const storage = createMemoryStorage(raw === undefined ? {} : { [SHEET_OPTIONS_KEY]: raw, [SLIDE_OPTIONS_KEY]: raw });
    const { api } = loadOfficeOptions(storage);
    assert.deepEqual(api.getSheetOptions(), SHEET_DEFAULTS, `sheet raw=${String(raw)}`);
    assert.deepEqual(api.getSlideOptions(), SLIDE_DEFAULTS, `slide raw=${String(raw)}`);
  }

  const invalidStorage = createMemoryStorage({
    [SHEET_OPTIONS_KEY]: JSON.stringify({
      defaultFontSizePt: [12],
      newSheetCount: true,
      userName: "가".repeat(65),
      calcMode: "bogus",
      calcOnSave: "yes",
      calcIterate: 1,
      calcIterateCount: 0,
      calcIterateDelta: -1,
      r1c1: "true",
      formulaAutocomplete: 0,
      useTableNames: "true",
      useGetPivotData: null,
      suggestLegacyFormulas: "false",
      backgroundErrorCheck: 1,
      errorIndicatorColor: "green",
      enterMoveDir: "diagonal",
      showGridlines: 0,
      showZeros: "false",
      autoRecoverMinutes: { value: 15 },
      defaultSaveFormat: "pdf",
      orphanSheetKey: "drop",
    }),
    [SLIDE_OPTIONS_KEY]: JSON.stringify({
      userName: 42,
      userInitials: "I".repeat(17),
      defaultAspect: "21:9",
      defaultSaveFormat: "key",
      autoRecoverMinutes: [15],
      endWithBlackSlide: "true",
      maxUndoSteps: 151,
      snapToGuides: 0,
      skipTransitionOnBack: "true",
      orphanSlideKey: "drop",
    }),
  });
  const invalid = loadOfficeOptions(invalidStorage);
  assert.deepEqual(invalid.api.getSheetOptions(), SHEET_DEFAULTS);
  assert.deepEqual(invalid.api.getSlideOptions(), SLIDE_DEFAULTS);
  assert.equal(Object.hasOwn(invalid.api.getSheetOptions(), "orphanSheetKey"), false);
  assert.equal(Object.hasOwn(invalid.api.getSlideOptions(), "orphanSlideKey"), false);

  const validStorage = createMemoryStorage({
    [SHEET_OPTIONS_KEY]: JSON.stringify({
      defaultFontSizePt: "409",
      newSheetCount: 16,
      userName: " 홍길동 ",
      calcMode: "manual",
      calcOnSave: false,
      calcIterate: true,
      calcIterateCount: "250",
      calcIterateDelta: "0.0005",
      r1c1: true,
      formulaAutocomplete: false,
      useTableNames: false,
      useGetPivotData: false,
      suggestLegacyFormulas: false,
      backgroundErrorCheck: false,
      errorIndicatorColor: "#00AA11",
      enterMoveDir: "none",
      showGridlines: false,
      showZeros: false,
      autoRecoverMinutes: "120",
      defaultSaveFormat: "csv",
      a11yLiveCheck: true,
      a11ySound: true,
      a11ySoundScheme: "classic",
      a11yAnimation: false,
      showFunctionScreenTips: false,
      showStartScreen: false,
      miniToolbar: false,
      quickAnalysis: false,
      livePreview: false,
    }),
    [SLIDE_OPTIONS_KEY]: JSON.stringify({
      userName: "이순신",
      userInitials: "LSS",
      defaultAspect: "4:3",
      defaultSaveFormat: "odp",
      autoRecoverMinutes: "15",
      endWithBlackSlide: true,
      maxUndoSteps: "150",
      snapToGuides: false,
      skipTransitionOnBack: true,
      a11yLiveCheck: true,
      a11ySound: true,
      a11ySoundScheme: "classic",
      a11yScreenTipShortcuts: false,
      showStartScreen: false,
      miniToolbar: false,
      livePreview: false,
    }),
  });
  const valid = loadOfficeOptions(validStorage);
  assert.deepEqual(valid.api.getSheetOptions(), {
    defaultFontSizePt: 409,
    newSheetCount: 16,
    userName: "홍길동",
    calcMode: "manual",
    calcOnSave: false,
    calcIterate: true,
    calcIterateCount: 250,
    calcIterateDelta: 0.0005,
    r1c1: true,
    formulaAutocomplete: false,
    useTableNames: false,
    useGetPivotData: false,
    suggestLegacyFormulas: false,
    backgroundErrorCheck: false,
    errorIndicatorColor: "#00aa11",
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
    pivotDefaultSubtotals: "top",
    pivotDefaultIncludeFiltered: false,
    pivotDefaultGrandTotals: "rowsAndColumns",
    pivotDefaultReportLayout: "compact",
    pivotDefaultRepeatLabels: false,
    pivotDefaultBlankRows: false,
    enterMoveDir: "none",
    showGridlines: false,
    showZeros: false,
    autoRecoverMinutes: 120,
    defaultSaveFormat: "csv",
    a11yLiveCheck: true,
    a11ySound: true,
    a11ySoundScheme: "classic",
    a11yAnimation: false,
    showFunctionScreenTips: false,
    showStartScreen: false,
    miniToolbar: false,
    quickAnalysis: false,
    livePreview: false,
    showQuickToolbar: true,
    quickToolbarPosition: "above",
    quickCommands: ["new", "open", "save", "undo", "redo", "print"],
    hiddenQuickCommands: [],
    ribbonCustomization: null,
    autoCorrectShowOptionsButton: true,
    autoCorrectTwoCaps: true,
    autoCorrectCap: true,
    autoCorrectWeekdays: true,
    autoCorrectCapsLock: true,
    autoCorrectKoreanEnglish: false,
    autoCorrectReplaceList: true,
    autoCorrectReplacements: [
      { from: "(c)", to: "©" },
      { from: "(e)", to: "€" },
      { from: "(ks)", to: "㉿" },
      { from: "(r)", to: "®" },
      { from: "(tel)", to: "☎" },
    ],
    autoFormatHyperlinks: true,
    autoFormatTableRows: true,
    autoFormatCalcColumns: true,
    proofIgnoreUppercase: true,
    proofIgnoreNumbers: true,
    proofIgnoreAddresses: true,
    proofFlagRepeated: true,
    proofMainWordListOnly: false,
    proofLanguage: "ko-KR",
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
    customLists: [],
  });
  assert.deepEqual(valid.api.getSlideOptions(), {
    userName: "이순신",
    userInitials: "LSS",
    defaultAspect: "4:3",
    defaultSaveFormat: "odp",
    autoRecoverMinutes: 15,
    endWithBlackSlide: true,
    maxUndoSteps: 150,
    snapToGuides: false,
    skipTransitionOnBack: true,
    a11yLiveCheck: true,
    a11ySound: true,
    a11ySoundScheme: "classic",
    a11yScreenTipShortcuts: false,
    showStartScreen: false,
    miniToolbar: false,
    livePreview: false,
    showQuickToolbar: true,
    quickToolbarPosition: "above",
    quickCommands: ["new", "open", "save", "undo", "redo", "print"],
    hiddenQuickCommands: [],
    ribbonCustomization: null,
    autoCorrectShowOptionsButton: true,
    autoCorrectTwoCaps: true,
    autoCorrectCap: true,
    autoCorrectWeekdays: true,
    autoCorrectCapsLock: true,
    autoCorrectKoreanEnglish: false,
    autoCorrectReplaceList: true,
    autoCorrectReplacements: [
      { from: "(c)", to: "\u00A9" },
      { from: "(e)", to: "\u20AC" },
      { from: "(ks)", to: "\u327F" },
      { from: "(r)", to: "\u00AE" },
      { from: "(tel)", to: "\u260E" },
    ],
    autoFormatHyperlinks: true,
    autoFormatTableRows: true,
    autoFormatCalcColumns: true,
    proofIgnoreUppercase: true,
    proofIgnoreNumbers: true,
    proofIgnoreAddresses: true,
    proofFlagRepeated: true,
    proofMainWordListOnly: false,
    proofCheckTyping: false,
    proofHideErrors: true,
    proofConfusedWords: false,
    proofMarkGrammar: true,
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

  assert.equal(valid.api.setSheetShowZeros(true), true);
  assert.equal(valid.api.setSlideSkipTransitionOnBack(false), false);
  const sheetSaved = JSON.parse(validStorage.getItem(SHEET_OPTIONS_KEY));
  const slideSaved = JSON.parse(validStorage.getItem(SLIDE_OPTIONS_KEY));
  assert.deepEqual(sortedKeys(sheetSaved), sortedKeys(SHEET_DEFAULTS));
  assert.deepEqual(sortedKeys(slideSaved), sortedKeys(SLIDE_DEFAULTS));

  const oldVersionOnly = createMemoryStorage({
    [`${SHEET_OPTIONS_KEY}.v0`]: JSON.stringify({ defaultFontSizePt: 24 }),
    [`${SLIDE_OPTIONS_KEY}.v0`]: JSON.stringify({ defaultAspect: "4:3" }),
  });
  const oldVersion = loadOfficeOptions(oldVersionOnly);
  assert.deepEqual(oldVersion.api.getSheetOptions(), SHEET_DEFAULTS, "legacy-version keys are not read");
  assert.deepEqual(oldVersion.api.getSlideOptions(), SLIDE_DEFAULTS, "legacy-version keys are not read");

  for (const module of ["HWP", "PDF", "BASE", "BOARD", "DOC"]) {
    assert.equal(oldVersion.api.openForModule({ module, document: null }), false, `${module} has no workbook/presentation options dialog`);
  }
  const html = read("crates/consorsoffice-app/ui/index.html");
  const optionItem = html.split(/\r?\n/).find((line) => line.includes('data-studio-menu-cmd="doc-options"'));
  assert.ok(optionItem?.includes('data-kinds="DOC SHEET SLIDE"'), "the option menu is limited to DOC, SHEET and SLIDE");
  assert.match(read("crates/consorsoffice-app/ui/workspace-session.js"), /"doc-options": \["DOC", "SHEET", "SLIDE"\]/);
});

test("DOC default theme rejects corrupt or oversized values and normalizes valid stored fields", () => {
  const loadDesign = (storage) => {
    const env = { localStorage: storage };
    loadUi("save-payload-doc-meta.js", env);
    loadUi("doc-design-ui.js", env);
    return env.__CONSORSOFFICE_DOC_DESIGN__;
  };
  const palette = ["#000000", "#ffffff", "#2c3c43", "#ebebeb", "#90c226", "#54a021", "#e6b91e", "#e76618", "#c42f1a", "#918655", "#99ca3c", "#b9d181"];
  const storage = createMemoryStorage({
    [DOC_THEME_KEY]: JSON.stringify({
      name: " 패싯 ",
      colors: palette,
      majorFont: " Noto Sans KR ",
      minorFont: "Noto Sans KR",
      styleSet: "modern",
      paraSpacing: "tight",
      effect: "moderate",
      orphanThemeField: "drop",
    }),
  });
  const api = loadDesign(storage);
  assert.deepEqual(api.loadDefaultTheme(), {
    name: "패싯",
    colors: ["000000", "FFFFFF", "2C3C43", "EBEBEB", "90C226", "54A021", "E6B91E", "E76618", "C42F1A", "918655", "99CA3C", "B9D181"],
    majorFont: "Noto Sans KR",
    minorFont: "Noto Sans KR",
    styleSet: "modern",
    paraSpacing: "tight",
    effect: "moderate",
  });

  const unknownEnums = loadDesign(createMemoryStorage({
    [DOC_THEME_KEY]: JSON.stringify({ colors: palette, styleSet: "evil", paraSpacing: "huge", effect: "loud" }),
  }));
  assert.equal(unknownEnums.loadDefaultTheme(), null, "a stored theme with unknown style fields is rejected as a whole");

  const corruptCases = [
    "{bad",
    "null",
    "[]",
    JSON.stringify({ colors: palette.slice(0, 11) }),
    JSON.stringify({ colors: palette.map((c, i) => (i === 4 ? "#12345" : c)) }),
    JSON.stringify({ colors: palette.map((c, i) => (i === 2 ? 123 : c)) }),
    JSON.stringify({ colors: palette, name: 42 }),
    JSON.stringify({ colors: palette, name: "가".repeat(129) }),
    JSON.stringify({ colors: palette, majorFont: "A".repeat(129) }),
  ];
  for (const raw of corruptCases) {
    assert.equal(loadDesign(createMemoryStorage({ [DOC_THEME_KEY]: raw })).loadDefaultTheme(), null, `raw=${raw.slice(0, 40)}`);
  }
  const blocked = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("full"); } };
  assert.equal(loadDesign(blocked).loadDefaultTheme(), null);
});

test("sheet auxiliary preferences reject corrupted lists, filter unknown values and keep defaults", () => {
  const recentStorage = createMemoryStorage({
    "consorsoffice.sheet.recentFunctions": JSON.stringify(["PMT", ["XLOOKUP"], "lower", "BAD SPACE", 5, "X".repeat(80), "PMT", "SUM"]),
  });
  const fnEnv = { localStorage: recentStorage, document: fakeDocument() };
  loadUi("sheet-fn-dialog.js", fnEnv);
  assert.deepEqual(fnEnv.__CONSORSOFFICE_SHEET_FN_DIALOG__.functionsOf("recent"), ["PMT", "LOWER", "SUM"]);
  for (const raw of ["{bad", "null", "{}"]) {
    const env = { localStorage: createMemoryStorage({ "consorsoffice.sheet.recentFunctions": raw }), document: fakeDocument() };
    loadUi("sheet-fn-dialog.js", env);
    assert.deepEqual(env.__CONSORSOFFICE_SHEET_FN_DIALOG__.functionsOf("recent"), []);
  }

  const errorStorage = createMemoryStorage({
    "consorsoffice.sheet.error-check-rules": JSON.stringify({
      evalError: "false",
      inconsistent: false,
      numberAsText: 0,
      omittedAdjacent: true,
      extraRule: "drop",
    }),
  });
  const errorEnv = { localStorage: errorStorage };
  loadUi("sheet-error-check.js", errorEnv);
  const errorApi = errorEnv.__CONSORSOFFICE_SHEET_ERROR_CHECK__;
  const RULE_DEFAULTS = {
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
  };
  assert.deepEqual(errorApi.loadRules(), { ...RULE_DEFAULTS, inconsistent: false });
  assert.deepEqual(errorApi.saveRules({ evalError: false, inconsistent: "no", numberAsText: true, omittedAdjacent: false, extraRule: true }), {
    ...RULE_DEFAULTS,
    evalError: false,
    numberAsText: true,
    omittedAdjacent: false,
  });
  assert.deepEqual(JSON.parse(errorStorage.getItem("consorsoffice.sheet.error-check-rules")), {
    ...RULE_DEFAULTS,
    evalError: false,
    numberAsText: true,
    omittedAdjacent: false,
  });
  const badErrorEnv = { localStorage: createMemoryStorage({ "consorsoffice.sheet.error-check-rules": "[]" }) };
  loadUi("sheet-error-check.js", badErrorEnv);
  assert.deepEqual(badErrorEnv.__CONSORSOFFICE_SHEET_ERROR_CHECK__.loadRules(), RULE_DEFAULTS);

  const aggEnv = { localStorage: createMemoryStorage(), __CONSORSOFFICE_SHEET_UTILS__: { normalizeFormattedNumericCell: (v) => String(v) } };
  loadUi("sheet-selection-chrome.js", aggEnv);
  const agg = aggEnv.__CONSORSOFFICE_SHEET_AGG_CONFIG__;
  const allAgg = ["avg", "count", "numCount", "min", "max", "sum"];
  assert.deepEqual([...agg.readAggMetrics()], allAgg);
  for (const raw of ["{bad", "{}", JSON.stringify(["bogus"]), JSON.stringify([5, null])]) {
    aggEnv.localStorage.setItem("consorsoffice.sheet.aggMetrics", raw);
    assert.deepEqual([...agg.readAggMetrics()], allAgg, `raw=${raw}`);
  }
  aggEnv.localStorage.setItem("consorsoffice.sheet.aggMetrics", JSON.stringify(["sum", "bogus", "sum"]));
  assert.deepEqual([...agg.readAggMetrics()], ["sum"]);
  aggEnv.localStorage.setItem("consorsoffice.sheet.aggMetrics", "[]");
  assert.deepEqual([...agg.readAggMetrics()], []);
  agg.writeAggMetrics(new Set(["max", "bogus", "sum"]));
  assert.deepEqual(JSON.parse(aggEnv.localStorage.getItem("consorsoffice.sheet.aggMetrics")), ["max", "sum"]);

  const formulaEnv = { localStorage: createMemoryStorage({ "consorsoffice.sheet.formulaBarShown": "0" }) };
  loadUi("sheet-view-options.js", formulaEnv);
  const createView = () => formulaEnv.__CONSORSOFFICE_CREATE_SHEET_VIEW_OPTIONS__({
    document: { getElementById: () => null, querySelectorAll: () => [] },
    grid: { setHeadersShown() {}, layoutChanged() {} },
    getActiveSheetName: () => "Sheet1",
    sheetHistory: null,
  });
  let view = createView();
  view.actions["view-formula-bar"]();
  assert.equal(formulaEnv.localStorage.getItem("consorsoffice.sheet.formulaBarShown"), "1");
  view.actions["view-formula-bar"]();
  assert.equal(formulaEnv.localStorage.getItem("consorsoffice.sheet.formulaBarShown"), "0");
  formulaEnv.localStorage.setItem("consorsoffice.sheet.formulaBarShown", "garbage");
  view = createView();
  view.actions["view-formula-bar"]();
  assert.equal(formulaEnv.localStorage.getItem("consorsoffice.sheet.formulaBarShown"), "0", "unknown values default to shown then toggle to hidden");
});

test("symbol recents and DOC review preferences reject damaged stored values", () => {
  const recentStorage = createMemoryStorage({
    "consorsoffice.symbol-recent": JSON.stringify(["※", "→", 5, ["★"], "", "가".repeat(9), "제어\n문자", "※", null]),
  });
  const symbolEnv = { localStorage: recentStorage };
  loadUi("doc-symbol-dialog.js", symbolEnv);
  const recentChildren = [];
  const recentEl = {
    replaceChildren(...children) { recentChildren.length = 0; recentChildren.push(...children); },
  };
  const symbolDoc = {
    getElementById(id) { return id === "symbol-picker-recent" ? recentEl : null; },
    createElement() {
      return {
        dataset: {}, style: {}, classList: { toggle() {} }, textContent: "",
        setAttribute() {}, addEventListener() {}, appendChild() {},
      };
    },
    documentElement: { addEventListener() {} },
  };
  const symbolDialog = symbolEnv.__CONSORSOFFICE_CREATE_DOC_SYMBOL_DIALOG__({
    document: symbolDoc,
    getActiveModule: () => "DOC",
    getDocRuns: () => ({ currentRange: () => null }),
    getDocPages: () => ({ pageCount: () => 1 }),
    extractEditableDocumentText: () => "",
    resolveActiveDocBlock: () => null,
    insertTextAtSelection: () => true,
    withDocStyleUndo: (fn) => fn(),
    computeSmartStats: () => ({}),
    syncActiveSlideDomStylesToDeck: () => {},
    openToolDialog: () => {},
    closeDialog: () => {},
    setFeedback: () => {},
    getSheetController: () => null,
    getSlideDeckCount: () => 1,
  });
  symbolDialog.openSymbolDialog();
  assert.deepEqual(recentChildren.map((node) => node.textContent), ["※", "→"]);

  for (const file of ["doc-notes-ui.js", "doc-review-pane-ui.js"]) {
    assert.match(read(`crates/consorsoffice-app/ui/${file}`), /const REVIEW_STORAGE_KEY = "consorsoffice\.doc-review";/);
  }
  const loadReview = (storage) => {
    const editor = { dataset: {} };
    const pane = { dataset: {} };
    const doc = {
      documentElement: { dataset: {} },
      getElementById(id) {
        if (id === "doc-editor") return editor;
        if (id === "doc-review-pane") return pane;
        return null;
      },
      querySelectorAll: () => [],
      addEventListener() {},
    };
    const env = { localStorage: storage, document: doc };
    loadUi("doc-review-pane-ui.js", env);
    return { editor, pane };
  };
  for (const raw of ["{bad", "null", "[]", JSON.stringify({ balloonMode: "evil", reviewerFilter: 42, markupMode: "evil", paneOrient: "diagonal" })]) {
    const restored = loadReview(createMemoryStorage({ [DOC_REVIEW_KEY]: raw }));
    assert.equal(restored.editor.dataset.eoMarkupMode, undefined);
    assert.equal(restored.pane.dataset.eoReviewOrient, undefined);
  }
  const restored = loadReview(createMemoryStorage({
    [DOC_REVIEW_KEY]: JSON.stringify({ balloonMode: "comments", reviewerFilter: "김철수", markupMode: "none", paneOrient: "horizontal", unknown: "drop" }),
  }));
  assert.equal(restored.editor.dataset.eoMarkupMode, "none");
  assert.equal(restored.pane.dataset.eoReviewOrient, "horizontal");
});

test("copilot browser preferences keep the v1 boundary, drop secrets and sanitize unknown keys", async () => {
  const env = { __CONSORSOFFICE_COPILOT_TEXT__: { utf8ByteLength: (text) => Buffer.byteLength(String(text), "utf8") } };
  loadUi("copilot-prefs.js", env);
  const { createCopilotPrefsStore, FALLBACK_PREFS_KEY, MAX_PREFS_STORAGE_BYTES } = env.__CONSORSOFFICE_COPILOT_PREFS__;
  const catalog = { DEFAULT_REASONING_EFFORT: "medium" };
  const makeStore = (storage) => {
    const store = createCopilotPrefsStore({ catalog, getStorage: () => storage });
    return store;
  };
  const snapshots = [];
  const oldOnly = createMemoryStorage({ "consorsoffice.copilot.prefs.v0": JSON.stringify({ activeProvider: "openai" }) });
  assert.equal(await makeStore(oldOnly).sync((snapshot) => snapshots.push(snapshot)), false);
  assert.deepEqual(snapshots, []);

  for (const raw of [
    "{bad",
    "[]",
    JSON.stringify({ activeProvider: "openai", apiKey: "sk-secret" }),
    JSON.stringify({ activeProvider: "openai", keysByProvider: { openai: "sk-secret" } }),
    JSON.stringify({ activeProvider: "openai", activeModel: "x".repeat(MAX_PREFS_STORAGE_BYTES + 1) }),
  ]) {
    const storage = createMemoryStorage({ [FALLBACK_PREFS_KEY]: raw });
    assert.equal(await makeStore(storage).sync((snapshot) => snapshots.push(snapshot)), false, `raw=${raw.slice(0, 40)}`);
  }
  assert.deepEqual(snapshots, []);

  const validStorage = createMemoryStorage({
    [FALLBACK_PREFS_KEY]: JSON.stringify({
      activeProvider: "openai",
      activeModel: " gpt-5 ",
      reasoningEffort: "INVALID EFFORT",
      urlsByProvider: { openai: "https://api.openai.com/v1", bad: "javascript:alert(1)" },
      modelsByProvider: { openai: "gpt-5", "bad provider": "x" },
      fastModelsByProvider: { openai: "gpt-5-mini" },
      orphanField: "drop",
    }),
  });
  assert.equal(await makeStore(validStorage).sync((snapshot) => snapshots.push(snapshot)), true);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshots)), [{
    activeProvider: "openai",
    activeModel: "gpt-5",
    reasoningEffort: "medium",
    urlsByProvider: { openai: "https://api.openai.com/v1" },
    modelsByProvider: { openai: "gpt-5" },
    fastModelsByProvider: { openai: "gpt-5-mini" },
    includeSecrets: false,
  }]);

  const saveStorage = createMemoryStorage();
  await makeStore(saveStorage).save({
    activeProvider: "openai",
    activeModel: "gpt-5",
    keyUpdates: { openai: { apiKey: "sk-never-store" } },
    orphanField: "drop",
  });
  const savedRaw = saveStorage.getItem(FALLBACK_PREFS_KEY);
  const saved = JSON.parse(savedRaw);
  assert.equal(savedRaw.includes("sk-never-store"), false);
  assert.equal(savedRaw.includes("apiKey"), false);
  assert.equal(savedRaw.includes("keyUpdates"), false);
  assert.equal(savedRaw.includes("orphanField"), false);
  assert.deepEqual(sortedKeys(saved), ["activeModel", "activeProvider", "fastModelsByProvider", "modelsByProvider", "reasoningEffort", "urlsByProvider"]);
});

test("HWP preferences validate stored values and keep their documented keys and defaults", async () => {
  const { TOOLBAR_LABELS_STORAGE_KEY, readToolbarLabels, setToolbarLabels } = await import(pathToFileURL(path.join(REPO, "apps/hwp-studio/src/ui/toolbar-labels.ts")).href);
  assert.equal(TOOLBAR_LABELS_STORAGE_KEY, "toolbar-labels");
  const labelStore = new Map();
  const labelItem = { classList: { toggle() {} }, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
  const labelHost = {
    root: { dataset: {} },
    menuItems: () => [labelItem],
    storage: () => ({ getItem: (k) => labelStore.get(k) ?? null, setItem: (k, v) => labelStore.set(k, v) }),
  };
  assert.equal(readToolbarLabels(labelHost), true);
  labelStore.set("toolbar-labels", "garbage");
  assert.equal(readToolbarLabels(labelHost), true, "only the exact hidden value hides labels");
  setToolbarLabels(false, labelHost);
  assert.equal(labelStore.get("toolbar-labels"), "hidden");
  assert.equal(readToolbarLabels(labelHost), false);
  const brokenLabelHost = {
    root: { dataset: {} },
    menuItems: () => [],
    storage: () => ({ getItem() { throw new Error("denied"); }, setItem() { throw new Error("full"); } }),
  };
  assert.equal(readToolbarLabels(brokenLabelHost), true, "unreadable storage falls back to shown");
  setToolbarLabels(false, brokenLabelHost);
  assert.equal(brokenLabelHost.root.dataset.toolbarLabels, "hidden", "write failure still updates this window");

  const { RULER_STORAGE_KEYS, readRuler, setRuler, initRulers } = await import(pathToFileURL(path.join(REPO, "apps/hwp-studio/src/ui/rulers.ts")).href);
  assert.deepEqual(RULER_STORAGE_KEYS, { h: "ruler-horizontal", v: "ruler-vertical" });
  const rulerStore = new Map();
  const rulerHost = {
    root: { dataset: {} },
    menuItems: () => [],
    storage: () => ({ getItem: (k) => rulerStore.get(k) ?? null, setItem: (k, v) => rulerStore.set(k, v) }),
    notifyResize() {},
  };
  initRulers(rulerHost);
  assert.deepEqual([rulerHost.root.dataset.rulerH, rulerHost.root.dataset.rulerV], ["shown", "shown"]);
  rulerStore.set("ruler-horizontal", "garbage");
  assert.equal(readRuler("h", rulerHost), true, "only the exact hidden value hides a ruler");
  setRuler("h", false, rulerHost);
  assert.equal(rulerStore.get("ruler-horizontal"), "hidden");
  assert.equal(rulerHost.root.dataset.rulerH, "hidden");
  const brokenRulerHost = {
    root: { dataset: {} },
    menuItems: () => [],
    storage: () => ({ getItem() { throw new Error("denied"); }, setItem() { throw new Error("full"); } }),
    notifyResize() {},
  };
  assert.equal(readRuler("v", brokenRulerHost), true);
  setRuler("v", false, brokenRulerHost);
  assert.equal(brokenRulerHost.root.dataset.rulerV, "hidden");

  const { DATE_CHOICE_STORAGE_KEY, DEFAULT_DATE_CHOICE, readDateChoice, writeDateChoice } = await import(pathToFileURL(path.join(REPO, "apps/hwp-studio/src/command/date-time-model.ts")).href);
  assert.equal(DATE_CHOICE_STORAGE_KEY, "date-time-format");
  const dateStorage = (value) => ({ getItem: () => value });
  for (const value of [
    null,
    "{bad",
    "null",
    JSON.stringify({ country: "xx", format: "yyyy-MM-dd" }),
    JSON.stringify({ country: "ko", format: "yyyy년 M월 d일" }),
    JSON.stringify({ country: 42, format: 5 }),
    JSON.stringify({ country: "ko", format: "x".repeat(200) }),
  ]) {
    assert.deepEqual(readDateChoice(dateStorage(value)), DEFAULT_DATE_CHOICE, `value=${String(value).slice(0, 40)}`);
  }
  assert.deepEqual(readDateChoice(dateStorage(JSON.stringify({ country: "ko", format: "HH:mm" }))), { country: "ko", format: "HH:mm" });
  assert.deepEqual(readDateChoice({ getItem() { throw new Error("denied"); } }), DEFAULT_DATE_CHOICE);
  const written = new Map();
  writeDateChoice({ country: "ko", format: "HH:mm" }, { setItem: (k, v) => written.set(k, v) });
  assert.deepEqual(JSON.parse(written.get(DATE_CHOICE_STORAGE_KEY)), { country: "ko", format: "HH:mm" });

  const { parseShellTheme, parseShellToolbarLabels, sanitizeShellContext, SHELL_THEMES } = await import(pathToFileURL(path.join(REPO, "apps/hwp-studio/src/embed/shell-menu.ts")).href);
  assert.deepEqual([...SHELL_THEMES], ["light", "dark", "system"]);
  assert.equal(parseShellTheme("?theme=dark"), "dark");
  assert.equal(parseShellTheme("?theme=neon"), null);
  assert.equal(parseShellToolbarLabels("?toolbarLabels=hidden"), false);
  assert.equal(parseShellToolbarLabels("?toolbarLabels=other"), null);
  const context = sanitizeShellContext({
    theme: "neon",
    toolbarLabels: "hidden",
    pdfExport: "yes",
    copilotOpen: 1,
    copilotInsetRight: 9999,
    recents: [{ id: "good_1", name: "문서" }, { id: "bad id", name: "무시" }, { id: "ok", name: "" }],
  });
  assert.deepEqual(context, {
    theme: null,
    recents: [{ id: "good_1", name: "문서" }],
    pdfExport: null,
    toolbarLabels: null,
    copilotOpen: null,
    copilotInsetRight: null,
    sharedActive: null,
    sharedCanUndo: null,
    sharedCanRedo: null,
    displayFileName: null,
    openWindows: null,
  });
  assert.ok(read("crates/consorsoffice-app/ui/shell-chrome.js").includes('const TOOLBAR_LABELS_KEY = "toolbar-labels";'));
  const hwpColorPicker = read("apps/hwp-studio/src/ui/color-picker.ts");
  assert.ok(hwpColorPicker.includes("const RECENT_COLORS_KEY = 'eo.recent-text-colors';"));
  assert.ok(hwpColorPicker.includes("return [...new Set(colors)].slice(0, RECENT_COLORS_LIMIT);"));
});

test("storage keys stay version-bounded without legacy migration and docs cite current settings keys", () => {
  const uiFiles = fs.readdirSync(path.join(REPO, "crates/consorsoffice-app/ui")).filter((name) => name.endsWith(".js"));
  const uiSource = uiFiles.map((name) => read(`crates/consorsoffice-app/ui/${name}`)).join("\n");
  for (const removed of ["__CONSORSOFFICE_STORAGE_MIGRATION__", "readStorageItem", "removeStorageItem", "migrateIndexedDb"]) {
    assert.equal(uiSource.includes(removed), false, `legacy storage migration helper must stay removed: ${removed}`);
  }
  assert.equal(fs.existsSync(uiPath("storage-migration.js")), false);
  assert.equal(fs.existsSync(path.join(REPO, "crates/consorsoffice-desktop/src/legacy_migration.rs")), false);

  for (const key of [
    "consorsoffice.theme-mode",
    "consorsoffice.doc.rulerShown",
    "consorsoffice.doc-options",
    "consorsoffice.doc-review",
    "consorsoffice.doc-default-theme",
    "consorsoffice.sheet-options",
    "consorsoffice.slide-options",
    "consorsoffice.sheet.formulaBarShown",
    "consorsoffice.sheet.error-check-rules",
    "consorsoffice.sheet.aggMetrics",
    "consorsoffice.sheet.recentFunctions",
    "consorsoffice.symbol-recent",
    "consorsoffice.recent-text-colors",
    "consorsoffice.recent-fill-colors",
    "consorsoffice.recent-font-colors",
    "consorsoffice.copilot.prefs.v1",
    "consorsoffice.copilot.instructions.v1",
    "consorsoffice.copilot.ghost.v1",
    "consorsoffice.copilot.next-question",
    "consorsoffice.doc-cite.master-list.v1",
    "toolbar-labels",
  ]) {
    assert.ok(uiSource.includes(`"${key}"`), `UI source keeps storage key ${key}`);
  }
  const workspaceSession = read("crates/consorsoffice-app/ui/workspace-session.js");
  assert.match(workspaceSession, /const AUTOSAVE_SCHEMA_VERSION = 1;/);
  assert.match(workspaceSession, /record\?\.version !== AUTOSAVE_SCHEMA_VERSION/);
  const windowBridge = read("crates/consorsoffice-app/ui/window-bridge.js");
  assert.match(windowBridge, /parsed\.version !== 1/);

  const parityDoc = read("docs/parity/doc.md");
  const rulerRow = parityDoc.split(/\r?\n/).find((line) => line.startsWith("| 보기 ▸ 표시 | 눈금자 |"));
  assert.ok(rulerRow, "parity doc keeps the DOC ruler row");
  assert.ok(rulerRow.includes("기본 숨김"), "parity doc states the DOC ruler default is hidden");
  assert.ok(rulerRow.includes('localStorage["consorsoffice.doc.rulerShown"]'));
  const optionsRow = parityDoc.split(/\r?\n/).find((line) => line.startsWith("| 파일 | 옵션 ▸ 일반·언어 교정·저장·고급 |"));
  assert.ok(optionsRow?.includes("11종"), "DOC option tabs document all 11 wired settings");
  const designSystem = read("docs/design-system.md");
  const rulerLine = designSystem.split(/\r?\n/).find((line) => line.includes("DOC 눈금자(C15)"));
  assert.ok(rulerLine?.includes("기본값은 숨김"), "design-system DOC ruler default matches code");
  assert.equal(rulerLine.includes("기본값은 표시"), false);
  assert.ok(designSystem.includes("consorsoffice.theme-mode"));
  assert.ok(designSystem.includes('localStorage["consorsoffice.doc.rulerShown"]'));

  const policy = read("docs/policy-decisions.md");
  assert.equal(policy.includes("consorsoffice.citation-master"), false, "the orphan citation storage key is gone");
  assert.ok(policy.includes("consorsoffice.doc-cite.master-list.v1"));

  const html = read("crates/consorsoffice-app/ui/index.html");
  const dialogSlice = (id) => {
    const start = html.indexOf(`<dialog id="${id}"`);
    assert.ok(start >= 0, `missing dialog ${id}`);
    return html.slice(start, html.indexOf("</dialog>", start));
  };
  const controlIds = (id) => [...dialogSlice(id).matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map((match) => match[1]);
  for (const [dialogId, sourceName] of [
    ["doc-options-dialog", "doc-options.js"],
    ["sheet-options-dialog", "office-options.js"],
    ["slide-options-dialog", "office-options.js"],
  ]) {
    const source = read(`crates/consorsoffice-app/ui/${sourceName}`);
    const ids = controlIds(dialogId);
    assert.ok(ids.length > 0, `dialog ${dialogId} has option controls`);
    for (const id of ids) {
      assert.ok(source.includes(`"${id}"`), `${sourceName} wires option control ${id}`);
    }
  }
});
