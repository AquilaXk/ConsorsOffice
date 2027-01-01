import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRunHarness, p, rangeOf } from "./test-support/doc-run-harness.mjs";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// Auto-correct and auto-format contract (PD-927): DOC option storage and text transforms,
// SHEET/SLIDE option storage, cell auto-link policy and JSON payload bounds, DOC link policy,
// and the live input guards across IME, modules and document replacement.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const read = (rel) => readText(path.join(REPO, rel));
const uiPath = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);
const loadUi = (name, env) => loadUiModule(uiPath(name), env);
const DOC_OPTIONS_KEY = "consorsoffice.doc-options";
const SHEET_OPTIONS_KEY = "consorsoffice.sheet-options";
const SLIDE_OPTIONS_KEY = "consorsoffice.slide-options";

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
  customLists: [],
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
    documentElement: root,
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    dispatchEvent() {},
  };
}

function loadDocOptions(storage) {
  const env = { localStorage: storage, document: fakeDocument() };
  loadUi("doc-options.js", env);
  return { env, api: env.__CONSORSOFFICE_DOC_OPTIONS__ };
}

function loadOfficeOptions(storage) {
  const env = { localStorage: storage, document: fakeDocument() };
  loadUi("office-options.js", env);
  return { env, api: env.__CONSORSOFFICE_OFFICE_OPTIONS__ };
}

function loadLinkApis() {
  const env = {};
  loadUi("doc-link.js", env);
  loadUi("sheet-link.js", env);
  return { doc: env.__CONSORSOFFICE_DOC_LINK__, sheet: env.__CONSORSOFFICE_SHEET_LINK__ };
}

function autoCorrectEnv(flags = {}) {
  const storage = createMemoryStorage({ [DOC_OPTIONS_KEY]: JSON.stringify(flags) });
  return loadDocOptions(storage).api;
}

const setCaret = (h, node, offset) => {
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(node, offset, node, offset));
};

test("DOC option storage rejects corrupt values, strips controls, bounds names and ignores invalid setters", () => {
  for (const raw of [undefined, "{bad", "null", "[]"]) {
    const storage = createMemoryStorage(raw === undefined ? {} : { [DOC_OPTIONS_KEY]: raw });
    assert.deepEqual(loadDocOptions(storage).api.getAll(), DOC_DEFAULTS, `raw=${String(raw)}`);
  }

  const corrupt = JSON.stringify({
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
    orphanOption: "drop me",
  });
  const corruptLoaded = loadDocOptions(createMemoryStorage({ [DOC_OPTIONS_KEY]: corrupt })).api.getAll();
  assert.deepEqual(corruptLoaded, DOC_DEFAULTS);
  assert.equal(Object.hasOwn(corruptLoaded, "orphanOption"), false);

  for (const minutes of [true, false, 0, 121, 1e999, "", " ", "12.5", "0x10", "1e2", "NaN", "Infinity", [], {}]) {
    const api = loadDocOptions(createMemoryStorage({
      [DOC_OPTIONS_KEY]: JSON.stringify({ autoRecoverMinutes: minutes }),
    })).api;
    assert.equal(api.autoRecoverMinutes(), 10, `autoRecoverMinutes=${String(minutes)}`);
  }

  const bounded = loadDocOptions(createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({
      userName: "😀".repeat(64),
      userInitials: "A".repeat(17),
    }),
  })).api;
  assert.equal(bounded.userName(), "😀".repeat(64), "name limit counts Unicode scalar values");
  assert.equal(bounded.userInitials(), "", "oversized initials fail closed to the default");

  const overName = loadDocOptions(createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({ userName: "😀".repeat(65) }),
  })).api;
  assert.equal(overName.userName(), DOC_DEFAULTS.userName);

  const controlled = loadDocOptions(createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({ userName: "제어\u0000\u009f문자", userInitials: "H\u009fK" }),
  })).api;
  assert.equal(controlled.userName(), "제어문자");
  assert.equal(controlled.userInitials(), "HK");

  const valid = {
    tabMarks: true,
    showHighlight: false,
    printBackground: true,
    userName: "홍길동",
    userInitials: "HK",
    miniToolbar: false,
    autoCorrectQuotes: true,
    autoCorrectArrows: true,
    autoCorrectCap: true,
    defaultSaveFormat: "odt",
    autoRecoverMinutes: " 120 ",
    rulerUnit: "in",
    dragDropEdit: false,
    defaultPasteMode: "text",
  };
  const storage = createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({ ...valid, orphanOption: "old" }),
  });
  const rawBefore = storage.getItem(DOC_OPTIONS_KEY);
  const loaded = loadDocOptions(storage);
  assert.deepEqual(loaded.api.getAll(), { ...DOC_DEFAULTS, ...valid, autoRecoverMinutes: 120 });
  assert.equal(loaded.api.setTabMarks("yes"), true, "an invalid setter value keeps the current value");
  assert.equal(storage.getItem(DOC_OPTIONS_KEY), rawBefore, "invalid setter writes nothing");
  assert.equal(loaded.api.setTabMarks(false), false);
  const saved = JSON.parse(storage.getItem(DOC_OPTIONS_KEY));
  assert.equal(Object.hasOwn(saved, "orphanOption"), false);
  assert.equal(saved.tabMarks, false);

  const blocked = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("full"); } };
  const blockedRun = loadDocOptions(blocked);
  assert.deepEqual(blockedRun.api.getAll(), DOC_DEFAULTS);
  assert.equal(blockedRun.api.setTabMarks(true), true, "a blocked store keeps the change for this window");
});

test("desktop auto-correct toggles stay independent and reject non-string and embedded fraction tokens", () => {
  const arrowsQuotes = autoCorrectEnv({ autoCorrectArrows: true, autoCorrectQuotes: true });
  assert.equal(arrowsQuotes.autoCorrectText('a --> b <-- c 1/2 1/4 3/4 "hi"'), "a \u2192 b \u2190 c \u00BD \u00BC \u00BE \u201Chi\u201D");
  assert.equal(arrowsQuotes.autoCorrectText("11/2 1/23 2/1/2"), "11/2 1/23 2/1/2", "fractions inside a number or date stay text");
  assert.equal(arrowsQuotes.autoCorrectText('say "hi" and \'bye\''), "say \u201Chi\u201D and \u2018bye\u2019");
  const both = autoCorrectEnv({ autoCorrectArrows: true, autoCorrectQuotes: true, autoCorrectCap: true });
  assert.equal(both.autoCorrectText("hello. world! again? lower\nnext line"), "Hello. World! Again? Lower\nNext line");
  for (const bad of [null, undefined, 123, {}, ["hello"]]) {
    assert.equal(both.autoCorrectText(bad), "", `autoCorrectText type ${typeof bad}`);
    assert.equal(both.autoCorrectAtCaret(bad), "", `autoCorrectAtCaret type ${typeof bad}`);
  }
  assert.equal(both.autoCorrectAtCaret("a -->"), "a \u2192");
  assert.equal(both.autoCorrectAtCaret("2-->"), "2\u2192");
  assert.equal(both.autoCorrectAtCaret("11/2"), "11/2");
  assert.equal(both.autoCorrectAtCaret("1/2"), "\u00BD");
  assert.equal(both.autoCorrectAtCaret('"hi"', true), "\u201Chi\u201D");
  assert.equal(both.autoCorrectAtCaret('"hi"', false), '"hi"', "a quote that may have opened before the tail is left alone");
  assert.equal(both.autoCorrectAtCaret("h", true), "H");
  assert.equal(both.autoCorrectAtCaret("h", false), "h");
  assert.equal(both.autoCorrectAtCaret("hello", true), "hello", "only the caret token is considered");
  assert.equal(both.autoCorrectAtCaret("a. b", false), "a. B");
  assert.equal(both.autoCorrectAtCaret("a\nb", false), "a\nB");

  const arrowsOnly = autoCorrectEnv({ autoCorrectArrows: true });
  assert.equal(arrowsOnly.autoCorrectText('--> "hi" hello'), '\u2192 "hi" hello');
  const quotesOnly = autoCorrectEnv({ autoCorrectQuotes: true });
  assert.equal(quotesOnly.autoCorrectText('--> "hi" hello'), '--> \u201Chi\u201D hello');
  const capOnly = autoCorrectEnv({ autoCorrectCap: true });
  assert.equal(capOnly.autoCorrectText("hello. world"), "Hello. World");

  const storedStrings = autoCorrectEnv({ autoCorrectArrows: "true", autoCorrectQuotes: 1, autoCorrectCap: null });
  assert.equal(storedStrings.autoCorrectText('--> "hi" hello'), '--> "hi" hello', "corrupt option types do not enable auto-correct");
});

test("SHEET and SLIDE option storage rejects corrupt values and invalid setters write nothing", () => {
  for (const raw of [undefined, "{bad", "null", "[]"]) {
    const storage = createMemoryStorage(raw === undefined ? {} : { [SHEET_OPTIONS_KEY]: raw, [SLIDE_OPTIONS_KEY]: raw });
    const { api } = loadOfficeOptions(storage);
    assert.deepEqual(api.getSheetOptions(), SHEET_DEFAULTS, `sheet raw=${String(raw)}`);
    assert.deepEqual(api.getSlideOptions(), SLIDE_DEFAULTS, `slide raw=${String(raw)}`);
  }

  const invalidStorage = createMemoryStorage({
    [SHEET_OPTIONS_KEY]: JSON.stringify({
      defaultFontSizePt: [12],
      newSheetCount: "0x10",
      userName: "가".repeat(65),
      calcMode: "bogus",
      r1c1: "true",
      enterMoveDir: "diagonal",
      showGridlines: 0,
      showZeros: "false",
      autoRecoverMinutes: "1e2",
      defaultSaveFormat: "pdf",
      orphan: "drop",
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
      orphan: "drop",
    }),
  });
  const invalid = loadOfficeOptions(invalidStorage);
  assert.deepEqual(invalid.api.getSheetOptions(), SHEET_DEFAULTS);
  assert.deepEqual(invalid.api.getSlideOptions(), SLIDE_DEFAULTS);
  assert.equal(Object.hasOwn(invalid.api.getSheetOptions(), "orphan"), false);
  assert.equal(Object.hasOwn(invalid.api.getSlideOptions(), "orphan"), false);

  const validStorage = createMemoryStorage({
    [SHEET_OPTIONS_KEY]: JSON.stringify({ defaultFontSizePt: "409", newSheetCount: 16, autoRecoverMinutes: " 120 " }),
    [SLIDE_OPTIONS_KEY]: JSON.stringify({ maxUndoSteps: "150", autoRecoverMinutes: "15" }),
  });
  const valid = loadOfficeOptions(validStorage);
  assert.equal(valid.api.getSheetOptions().defaultFontSizePt, 409);
  assert.equal(valid.api.getSheetOptions().newSheetCount, 16);
  assert.equal(valid.api.getSheetOptions().autoRecoverMinutes, 120);
  assert.equal(valid.api.getSlideOptions().maxUndoSteps, 150);
  assert.equal(valid.api.getSlideOptions().autoRecoverMinutes, 15);

  const beforeSheet = validStorage.getItem(SHEET_OPTIONS_KEY);
  assert.equal(valid.api.setSheetShowZeros("yes"), true, "invalid boolean keeps the current value");
  assert.equal(validStorage.getItem(SHEET_OPTIONS_KEY), beforeSheet);
  assert.equal(valid.api.setSheetShowZeros(false), false);
  assert.equal(valid.api.getSheetOptions().showZeros, false);

  const beforeSlide = validStorage.getItem(SLIDE_OPTIONS_KEY);
  assert.equal(valid.api.setSlideSkipTransitionOnBack(1), false, "invalid boolean keeps the current value");
  assert.equal(validStorage.getItem(SLIDE_OPTIONS_KEY), beforeSlide);
  assert.equal(valid.api.setSlideSkipTransitionOnBack(true), true);
  assert.equal(valid.api.getSlideOptions().skipTransitionOnBack, true);
});

test("auto-link policy rejects corrupt types, Unicode spaces, oversized scalar counts and duplicate cell links", () => {
  const { doc, sheet } = loadLinkApis();
  for (const bad of [null, 123, {}, ["https://example.com"], { toString: () => "https://example.com" }]) {
    assert.equal(sheet.autoTarget(bad), null, `autoTarget ${Object.prototype.toString.call(bad)}`);
    assert.equal(sheet.normalizeTarget(bad), null);
    assert.equal(sheet.make(bad, "tip"), null);
    assert.equal(doc.normalizeUrl(bad), null);
    assert.equal(doc.normalizeTarget(bad), null);
    assert.equal(doc.normalizeEmail(bad), null);
    assert.equal(doc.normalizeAnchor(bad), null);
  }
  for (const space of ["\u00a0", "\u2028", "\u3000"]) {
    assert.equal(sheet.autoTarget("https://example.com/" + space + "x"), null);
    assert.equal(doc.normalizeUrl("https://example.com/" + space + "x"), null);
  }
  assert.deepEqual({ ...sheet.make("https://example.com/a", ["팁"]) }, { target: "https://example.com/a" });
  assert.deepEqual({ ...sheet.make("https://example.com/a", "팁\u0000") }, { target: "https://example.com/a", tip: "팁" });

  const prefix = "https://a.b/";
  const atBound = prefix + "😀".repeat(2048 - prefix.length);
  const overBound = prefix + "😀".repeat(2049 - prefix.length);
  assert.equal(sheet.normalizeTarget(atBound), atBound, "the address limit counts Unicode scalar values");
  assert.equal(sheet.autoTarget(atBound), atBound);
  assert.equal(doc.normalizeUrl(atBound), atBound);
  assert.equal(sheet.normalizeTarget(overBound), null);
  assert.equal(sheet.autoTarget(overBound), null);
  assert.equal(doc.normalizeUrl(overBound), null);

  const map = {};
  const accepted = sheet.attach(map, [
    { ref: "A1", target: "https://example.com/first" },
    { ref: "A1", target: "https://example.com/second" },
    { ref: ["A2"], target: "https://example.com/array-ref" },
    { ref: "A2", target: "https://example.com/second-cell" },
    { ref: "B2", target: ["https://example.com/array-target"] },
    { ref: "C3", target: "https://example.com/tip", tip: 7 },
  ]);
  assert.equal(accepted, 3);
  assert.equal(map.A1.link.target, "https://example.com/first", "the first valid link of a cell wins");
  assert.equal(map.A2.link.target, "https://example.com/second-cell");
  assert.equal(map.B2, undefined);
  assert.deepEqual({ ...map.C3.link }, { target: "https://example.com/tip" });
  assert.equal(sheet.attach(null, []), 0);
  assert.equal(sheet.attach([], [{ ref: "A1", target: "https://example.com/a" }]), 0);
});

test("live auto-correct guards IME, invalid offsets, non-editable roots, protected documents and module switches", async () => {
  const localStorage = createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({ autoCorrectArrows: true, autoCorrectQuotes: true, autoCorrectCap: true }),
  });
  const h = await createRunHarness([p("hello -->")], { localStorage });
  const { document, editor } = h;
  let paragraph = h.blocks[0];
  const input = (extra = {}) => editor.dispatchEvent({ type: "input", inputType: "insertText", data: ">", isComposing: false, ...extra });
  const reset = (text) => {
    paragraph.textContent = text;
    return paragraph.firstChild;
  };

  let tn = reset("hello -->");
  setCaret(h, tn, tn.textContent.length);
  input();
  assert.equal(paragraph.textContent, "hello \u2192");

  tn = reset("hello -->");
  setCaret(h, tn, tn.textContent.length);
  input({ isComposing: true });
  assert.equal(paragraph.textContent, "hello -->", "IME composition leaves text untouched");
  input({ inputType: "insertCompositionText" });
  assert.equal(paragraph.textContent, "hello -->", "composition input leaves text untouched");
  input({ inputType: "insertFromPaste" });
  assert.equal(paragraph.textContent, "hello -->", "paste is not auto-corrected");

  tn = reset("hello -->");
  h.selection.removeAllRanges();
  h.selection.addRange({ startContainer: tn, startOffset: Infinity, endContainer: tn, endOffset: Infinity, collapsed: true });
  input();
  assert.equal(paragraph.textContent, "hello -->", "a non-finite caret offset is refused");
  setCaret(h, tn, tn.textContent.length + 5);
  input();
  assert.equal(paragraph.textContent, "hello -->", "an out-of-range caret offset is refused");

  editor.setAttribute("contenteditable", "false");
  setCaret(h, tn, tn.textContent.length);
  input();
  assert.equal(paragraph.textContent, "hello -->", "a non-editable root refuses auto-correct");
  editor.setAttribute("contenteditable", "true");

  const lock = document.createElement("span");
  lock.setAttribute("contenteditable", "false");
  lock.textContent = "locked -->";
  paragraph.replaceChildren(lock);
  setCaret(h, lock.firstChild, lock.textContent.length);
  input();
  assert.equal(lock.textContent, "locked -->", "a non-editable descendant refuses auto-correct");

  tn = reset("hello -->");
  setCaret(h, tn, tn.textContent.length);
  editor.dataset.eoProtection = "readOnly";
  input();
  assert.equal(paragraph.textContent, "hello -->", "a protected document refuses auto-correct");
  delete editor.dataset.eoProtection;

  switchModule(document, "SHEET");
  await flushAsyncTurns(6);
  setCaret(h, tn, tn.textContent.length);
  input();
  assert.equal(paragraph.textContent, "hello -->", "SHEET module input does not touch the document editor");
  switchModule(document, "HWP");
  await flushAsyncTurns(6);
  setCaret(h, tn, tn.textContent.length);
  input();
  assert.equal(paragraph.textContent, "hello -->", "HWP module input does not touch the document editor");
  switchModule(document, "DOC");
  await flushAsyncTurns(6);
  paragraph = editor.querySelector("p");
  assert.ok(paragraph, "returning to DOC restores the document paragraph");
  tn = reset("hello -->");
  setCaret(h, tn, tn.textContent.length);
  input();
  assert.equal(paragraph.textContent, "hello \u2192", "returning to DOC restores only its own auto-correct");

  editor.dataset.eoDocFlavor = "pages";
  const app = document.getElementById("app");
  if (app) app.dataset.docFlavor = "pages";
  tn = reset("hello -->");
  setCaret(h, tn, tn.textContent.length);
  input();
  assert.equal(paragraph.textContent, "hello \u2192", "the Pages flavor shares the DOC auto-correct input path");
  delete editor.dataset.eoDocFlavor;
  if (app) delete app.dataset.docFlavor;

  const old = reset("old -->");
  setCaret(h, old, old.textContent.length);
  const fresh = document.createElement("p");
  fresh.textContent = "new -->";
  editor.replaceChildren(fresh);
  input();
  assert.equal(fresh.textContent, "new -->", "a stale selection from the previous document is ignored");
  assert.equal(old.textContent, "old -->");
  setCaret(h, fresh.firstChild, fresh.firstChild.textContent.length);
  input();
  assert.equal(fresh.textContent, "new \u2192");
});

test("HWP and protected input cannot reset document checklist state; HWP and Pages have no separate auto-correct option surface", async () => {
  const localStorage = createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({ autoCorrectArrows: true }),
  });
  const h = await createRunHarness([p("body")], { localStorage });
  const { document, editor } = h;
  const list = document.createElement("ul");
  list.dataset.eoList = "task";
  const item = document.createElement("li");
  item.dataset.eoChecked = "true";
  list.appendChild(item);
  editor.appendChild(list);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(item, 0, item, 0));

  switchModule(document, "HWP");
  await flushAsyncTurns(6);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(item, 0, item, 0));
  editor.dispatchEvent({ type: "input", inputType: "insertParagraph", isComposing: false });
  assert.equal(item.dataset.eoChecked, "true", "HWP input does not reset the hidden DOC checklist");

  switchModule(document, "DOC");
  await flushAsyncTurns(6);
  const liveItem = editor.querySelector("li");
  assert.ok(liveItem, "returning to DOC restores the checklist item");
  assert.equal(liveItem.dataset.eoChecked, "true");
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(liveItem, 0, liveItem, 0));
  editor.dataset.eoProtection = "readOnly";
  editor.dispatchEvent({ type: "input", inputType: "insertParagraph", isComposing: false });
  assert.equal(liveItem.dataset.eoChecked, "true", "a protected document does not reset checklist state");
  delete editor.dataset.eoProtection;
  editor.dispatchEvent({ type: "input", inputType: "insertParagraph", isComposing: false });
  assert.equal(liveItem.dataset.eoChecked, "false", "an editable DOC paragraph clears a checked empty checklist item");

  const html = read("crates/consorsoffice-app/ui/index.html");
  const optionItem = html.split(/\r?\n/).find((line) => line.includes('data-studio-menu-cmd="doc-options"'));
  assert.ok(optionItem?.includes('data-kinds="DOC SHEET SLIDE"'), "DOC options are not exposed in HWP");
  const session = read("crates/consorsoffice-app/ui/workspace-session.js");
  assert.match(session, /"doc-options": \["DOC", "SHEET", "SLIDE"\]/);
  const docOptions = read("crates/consorsoffice-app/ui/doc-options.js");
  assert.match(docOptions, /const STORAGE_KEY = "consorsoffice\.doc-options";/);
  assert.equal((html.match(/data-studio-menu-cmd="doc-options"/g) || []).length > 0, true);
});
