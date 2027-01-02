(function (host) {
  "use strict";

  const document = host.document;
  const URL = host.URL;

  const ribbonCatalog = host.__CONSORSOFFICE_RIBBON_CATALOG__;
  const desktopBridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
  const {
    RIBBON_CATEGORY_TOOLS, MODULE_SHORT_BADGES, DEFAULT_HWP_EDITOR_NODES,
    createEmptySlideStyleFields, createInitialSlideDeckState, createDefaultRibbonState, formatPlatformShortcut,
  } = ribbonCatalog;

  const slideDeckState = createInitialSlideDeckState();
  const localRibbonState = createDefaultRibbonState();

  let activeModule = "DOC";
  let activeSheetName = "Sheet1";
  let activeSheetCellRef = "A1";
  let activeSlideIndex = 0;
  let slideLaserActive = false;
  let pdfRotationDeg = 0;
  let activeShortcutModifier = "⌘";
  let workspaceHistoryQueue = Promise.resolve();

  const docTabStore = { DOC: null, HWP: null };

  const sheetDataStore = Object.assign(Object.create(null), { Sheet1: null });
  const sheetRowCounts = Object.create(null);
  let workspaceSession = null, copilotUi = null;
  let docIme = null, docPaste = null, docRunsUi = null, docLink = null, docToc = null, docTable = null, docPages = null, docPageFrame = null, docPageSetup = null, hwpHost = null, hwpSession = null, windowBridge = null, docSharedBuffer = null;
  let findReplace = null;
  const icons = host.__CONSORSOFFICE_ICONS__;

  function chainWorkspaceQueue(opFn) {
    const run = workspaceHistoryQueue.then(opFn, opFn);
    workspaceHistoryQueue = run.then(() => {}, () => {});
    return run;
  }

  function enqueueWorkspaceHistoryOp(opFn, options = {}) {
    const run = chainWorkspaceQueue(opFn);
    if (options.markEdit !== false) workspaceSession?.noteActivity();
    return run;
  }

  const { parseCellRefParts, normalizeFormattedNumericCell, localScrubPii } = host.__CONSORSOFFICE_SHEET_UTILS__;
  const { invokeIpc, canStream: canStreamIpc } = host.__CONSORSOFFICE_CREATE_IPC_TRANSPORT__({ document, host, desktopBridge });
  const pdfEdit = host.__CONSORSOFFICE_CREATE_PDF_EDIT__({ document, desktopBridge, getPdfRotationDeg: () => pdfRotationDeg });
  host.__CONSORSOFFICE_INVOKE_BACKEND__ = invokeIpc;
  const {
    isExcludedDocChromeElement, extractEditableDocumentText, collectActiveScrubGroups, applyScrubResultsToGroups, tokenizeFormulaStringLiterals,
  } = host.__CONSORSOFFICE_CREATE_PII_SCRUBBER__({ document, invokeIpc });

  let sheetController = null, workspacePanels = null, slideStudio = null, shellChrome = null;
  let pdfStudio = null, helpDialog = null, overviewRuler = null;
  const snapshotDomSheetCells = () => sheetController.snapshotDomSheetCells();

  const sheetStoreHelpers = host.__CONSORSOFFICE_CREATE_SHEET_STORE__({
    invokeIpc, normalizeFormattedNumericCell, tokenizeFormulaStringLiterals,
    getColumnWidths: () => sheetController?.getColumnWidths?.(),
    getFileName: () => windowBridge?.getDocumentName("SHEET"),
  });

  windowBridge = host.__CONSORSOFFICE_WINDOW_BRIDGE__.createWindowBridge({
    document, env: host, desktopBridge, getActiveModule: () => activeModule,
    setFeedback: (text) => setStatusFeedback(text),
    onRecentsChanged: (entries) => shellChrome.pushRecents(entries),
    settleDirty: () => workspaceSession.settle(),
    isDirty: () => workspaceSession.isDirty(),
    save: () => saveWorkspaceDocument({ closing: true }),
    hasSharedPeers: () => docSharedBuffer?.hasOtherPeers?.() === true,
    beforeClose: () => docSharedBuffer?.flushPendingSync?.(),
    onBeforeCloseWindow: () => docSharedBuffer?.leave?.(),
    listSharedWindows: () => docSharedBuffer?.listPeerWindows?.() || [],
    onSharedViewChanged: () => {
      if (activeModule === "HWP") {
        docSharedBuffer?.syncHwpShellContext?.();
        return;
      }
      if (activeModule !== "DOC") return;
      const fileEl = document.getElementById("status-doc-filename");
      if (!fileEl) return;
      const shown = windowBridge.getDisplayDocumentName("DOC") || "제목 없음";
      const cur = String(fileEl.textContent || "");
      const sep = cur.indexOf(" — ");
      fileEl.textContent = shown + (sep >= 0 ? cur.slice(sep) : " — 1페이지");
    },
    discardStoredState: () => {
      const cleanup = workspaceSession.discardStoredState();
      const hwpCleanup = Promise.resolve(hwpSession.discardAutosave()).catch(() => {});
      host.__CONSORSOFFICE_SHEET_TAB_STRIP__?.clearGroup?.();
      host.__CONSORSOFFICE_SLIDE_MEDIA__?.reset?.();
      return Promise.all([Promise.resolve(cleanup), hwpCleanup]).then(() => true);
    },
  });

  const ribbonHistory = host.__CONSORSOFFICE_CREATE_RIBBON_HISTORY__({
    document, invokeIpc, docTabStore, sheetDataStore, sheetRowCounts, slideDeckState,
    localRibbonState, ribbonCatalog, sheetStoreHelpers, extractEditableDocumentText,
    getSheetController: () => sheetController,
    getWorkspacePanels: () => workspacePanels, getDocRuns: () => docRunsUi, getDocLink: () => docLink, getDocToc: () => docToc, getDocTable: () => docTable, getDocPages: () => docPages, getDocPageSetup: () => docPageSetup, getSlideStudio: () => slideStudio,
    getActiveModule: () => activeModule, getHwpHost: () => hwpHost,
    getWindowBridge: () => windowBridge,
    setActiveModule: (next) => { activeModule = next; },
    getActiveSheetName: () => activeSheetName,
    setActiveSheetName: (next) => { activeSheetName = next; },
    getActiveSheetCellRef: () => activeSheetCellRef,
    getActiveSlideIndex: () => activeSlideIndex,
    getPdfRotationDeg: () => pdfRotationDeg,
    setPdfRotationDeg: (next) => { pdfRotationDeg = next; },
    getPdfEdit: () => pdfEdit,
    enqueueWorkspaceHistoryOp,
    onModuleApplied: (mod, source = "user") => { docIme?.abandon(); if (mod !== "DOC") host.__CONSORSOFFICE_DOC_SPLIT__?.close?.({ silent: true }); if (mod !== "SHEET") host.__CONSORSOFFICE_SHEET_SPLIT__?.onLeaveSheetModule?.(); workspaceSession?.applyModuleContext(mod); if (mod === "SHEET") host.__CONSORSOFFICE_SHEET_SPLIT__?.onEnterSheetModule?.(); copilotUi?.onModuleChanged(source); syncZoomTargetForModule(mod); findReplace?.onModuleChanged?.(); },
  });

  docIme = host.__CONSORSOFFICE_CREATE_DOC_IME__({
    getActiveModule: () => activeModule, getDocTab: (mod) => docTabStore[mod],
    captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot, pushRawUndoSnapshot: ribbonHistory.pushRawUndoSnapshot,
    getEpoch: ribbonHistory.getHistoryMutationEpoch, markDocStale: () => workspacePanels.markActiveDocTabStale(),
    computeStats: () => workspacePanels.scheduleSmartStats(),
    selectionIsRange: () => { const r = host.getSelection?.()?.rangeCount ? host.getSelection().getRangeAt(0) : null; return Boolean(r && !r.collapsed && document.getElementById("doc-editor")?.contains(r.startContainer)); },
  });
  docRunsUi = host.__CONSORSOFFICE_CREATE_DOC_RUNS_UI__({
    document, getActiveModule: () => activeModule, saveDocState: () => workspacePanels.saveActiveDocTabState(), isComposing: docIme.isComposing,
    captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot,
    commitDeferredUndoSnapshot: ribbonHistory.commitDeferredUndoSnapshot,
  });
  host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ = docRunsUi;
  docPaste = host.__CONSORSOFFICE_CREATE_DOC_PASTE__({ document, env: host, withUndo: docRunsUi.withUndo, setFeedback: (text) => setStatusFeedback(text), getActiveModule: () => activeModule });
  docLink = host.__CONSORSOFFICE_CREATE_DOC_LINK__({
    document, env: host, getRange: () => docRunsUi.currentRange(), withUndo: docRunsUi.withUndo, setFeedback: (text) => setStatusFeedback(text),
    getActiveModule: () => activeModule, onSlideLink: (url, text, elId) => slideStudio?.appendLink?.(url, text, elId),
  });

  docToc = host.__CONSORSOFFICE_CREATE_DOC_TOC__({
    document, env: host, getRange: () => docRunsUi.currentRange(), withUndo: docRunsUi.withUndo, setFeedback: (text) => setStatusFeedback(text),
    runCommand: (toc) => ribbonHistory.executeTrackedRibbonCommand("doc-mod-toc", { toc }),
  });
  docTable = host.__CONSORSOFFICE_CREATE_DOC_TABLE__({ document, env: host, getRange: () => docRunsUi.currentRange(), withUndo: docRunsUi.withUndo, setFeedback: (text) => setStatusFeedback(text), captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot, commitDeferredUndoSnapshot: ribbonHistory.commitDeferredUndoSnapshot, saveDocState: () => workspacePanels.saveActiveDocTabState(), getActiveModule: () => activeModule, isHwpEmbedActive: () => hwpHost?.isEmbedActive?.() === true, onSlideComment: (text) => slideStudio?.addComment?.(text) });
  docPages = host.__CONSORSOFFICE_CREATE_DOC_PAGES__({ document, env: host, withUndo: docRunsUi.withUndo, onChange: () => workspacePanels.renderPageStatus() });
  docPageFrame = host.__CONSORSOFFICE_CREATE_DOC_PAGE_FRAME__({ document, env: host, withUndo: docRunsUi.withUndo, setFeedback: (text) => setStatusFeedback(text), getFileName: () => windowBridge?.getDocumentName(activeModule), getActiveModule: () => activeModule });

  docPageSetup = host.__CONSORSOFFICE_CREATE_DOC_PAGE_SETUP__({ document, env: host, withUndo: docRunsUi.withUndo, setFeedback: (text) => setStatusFeedback(text), getFrameMargins: () => docPageFrame.margins(), getActiveModule: () => activeModule });

  sheetController = host.__CONSORSOFFICE_CREATE_SHEET_CONTROLLER__({
    document, sheetDataStore, sheetRowCounts, sheetStoreHelpers,
    getActiveModule: () => activeModule,
    getActiveSheetName: () => activeSheetName,
    setActiveSheetName: (next) => { activeSheetName = next; },
    getActiveSheetCellRef: () => activeSheetCellRef,
    setActiveSheetCellRef: (next) => { activeSheetCellRef = next; }, getWorkbookName: () => windowBridge?.getDocumentName("SHEET"),
    enqueueWorkspaceHistoryOp,
    restoreWorkspaceSnapshot: ribbonHistory.restoreWorkspaceSnapshot,
    sheetHistory: ribbonHistory.sheetHistory,
    onSheetSwitchedOutline: () => workspacePanels.renderModuleOutline("SHEET"),
    onSheetSwitched: (target) => { findReplace?.onSheetSwitched?.(target); copilotUi?.onSheetSwitched?.(target); },
    onClearMenuStateChanged: () => shellChrome?.pushMenuState?.(),
  });
  host.__CONSORSOFFICE_SHEET_CONTROLLER__ = sheetController;

  workspacePanels = host.__CONSORSOFFICE_CREATE_WORKSPACE_PANELS__({
    document, URL, invokeIpc, docTabStore, sheetDataStore, slideDeckState, localRibbonState,
    getDocRuns: () => docRunsUi, getDocTable: () => docTable, getDocPages: () => docPages, getDocPageFrame: () => docPageFrame, defaultHwpEditorNodes: DEFAULT_HWP_EDITOR_NODES, createEmptySlideStyleFields,
    parseCellRefParts, isExcludedDocChromeElement, extractEditableDocumentText,
    collectActiveScrubGroups, applyScrubResultsToGroups,
    scrubSheetStoreMap: sheetStoreHelpers.scrubSheetStoreMap, sheetController,
    getActiveModule: () => activeModule, getHwpHost: () => hwpHost, getHwpSession: () => hwpSession,
    getWindowBridge: () => windowBridge, getFileOpen: () => fileOpen,
    getActiveSheetName: () => activeSheetName,
    getActiveSheetCellRef: () => activeSheetCellRef,
    getActiveSlideIndex: () => activeSlideIndex,
    setActiveSlideIndex: (next) => { activeSlideIndex = next; },
    getPdfRotationDeg: () => pdfRotationDeg,
    getPdfEdit: () => pdfEdit,
    onSlideRendered: (idx) => slideStudio?.afterRender(idx),
    enqueueWorkspaceHistoryOp,
    runExclusive: chainWorkspaceQueue,
    captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot,
    commitDeferredUndoSnapshot: ribbonHistory.commitDeferredUndoSnapshot,
    runStudioClipboardCommand: (cmd, withUndo) => workspaceSession.runClipboardCommand(cmd, withUndo),
    insertTextAtSelection: (text) => workspaceSession.insertTextAtSelection(text),
  });

  workspaceSession = host.__CONSORSOFFICE_CREATE_WORKSPACE_SESSION__({
    document, shortcutBindings: ribbonCatalog.WORKSPACE_SHORTCUT_BINDINGS,
    getActiveModule: () => activeModule, getHwpHost: () => hwpHost,
    captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot,
    restoreWorkspaceSnapshot: ribbonHistory.restoreWorkspaceSnapshot,
    runExclusive: chainWorkspaceQueue,
    getWorkspacePanels: () => workspacePanels, getDocPaste: () => docPaste,
    getSheetController: () => sheetController, getSheetStore: () => sheetDataStore,
    getDocumentId: () => windowBridge.launch.windowId,
    getRecoveryModule: () => (activeModule === "DOC" && document.getElementById("doc-editor")?.dataset?.eoDocFlavor === "pages" ? "PAGES" : activeModule),
    getDocumentTitle: () => windowBridge.getDocumentName(),
    getTitles: () => windowBridge.getTitles(),
    applyTitles: (next) => windowBridge.applyTitles(next),
    desktopBridge,
    captureHwpHandoffRecord: async () => {
      const hwpState = await hwpSession?.exportSharedState?.();
      if (!hwpState) return null;
      docSharedBuffer?.seedHwpState?.(hwpState);
      return {
        hwpState,
        dirty: Boolean(hwpSession?.isDirty?.()),
        title: windowBridge.getDocumentName("HWP") || hwpState.fileName,
      };
    },
    onDirtyChange: (unsaved) => windowBridge.setDirty(unsaved),
    isCapturePaused: () => copilotUi?.isPerforming() === true, whenCaptureAllowed: () => copilotUi?.whenIdle() ?? Promise.resolve(),
    isDesktopShell: () => desktopBridge.isAvailable(),
    onMenuContext: (commandModule) => shellChrome.pushMenuState(commandModule), onMenuItemsApplied: () => { docTable.syncMenu(); sheetController?.syncCfClearMenu?.(); host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncControls?.(); },
  });

  host.__CONSORSOFFICE_DOC_SPLIT__ = host.__CONSORSOFFICE_CREATE_DOC_WINDOW_SPLIT__?.({
    document,
    getActiveModule: () => activeModule,
    getDocRuns: () => docRunsUi,
    captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot,
    commitDeferredUndoSnapshot: ribbonHistory.commitDeferredUndoSnapshot,
    saveDocState: () => workspacePanels.saveActiveDocTabState(),
    runUndo: () => void ribbonHistory.performWorkspaceUndo().catch(() => {}),
    runRedo: () => void ribbonHistory.performWorkspaceRedo().catch(() => {}),
    setStatusFeedback: (text) => setStatusFeedback(text),
  });

  const pdfWindowSplit = host.__CONSORSOFFICE_CREATE_PDF_WINDOW_SPLIT__?.({
    document,
    env: host,
    getActiveModule: () => activeModule,
    getWindowBridge: () => windowBridge,
    getPdfPages: () => workspacePanels.getPdfPages(),
    getPdfCurrentPage: () => workspacePanels.getPdfCurrentPage(),
    getPdfRotationDeg: () => pdfRotationDeg,
    setCanonicalPage: (pageNum, opts) => workspacePanels.goToPdfPage(pageNum, opts),
    getHostZoom: () => Number(localRibbonState.zoomPercent || 100),
    syncHostZoomDisplay: (pct) => syncExternalZoom(pct),
    applyHostSingleZoom: (pct) => applyZoomPercent(pct),
    setStatusFeedback: (text) => setStatusFeedback(text),
  });
  host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__ = pdfWindowSplit;

  host.__CONSORSOFFICE_SHEET_SPLIT__ = host.__CONSORSOFFICE_CREATE_SHEET_WINDOW_SPLIT__?.({
    document,
    getActiveModule: () => activeModule,
    getActiveSheetName: () => activeSheetName,
    getSheetController: () => sheetController,
    getWindowBridge: () => windowBridge,
    setStatusFeedback: (text) => setStatusFeedback(text),
  });

  docSharedBuffer = host.__CONSORSOFFICE_CREATE_DOC_SHARED_BUFFER__?.({
    document,
    env: host,
    getActiveModule: () => activeModule,
    getWindowId: () => windowBridge.launch.windowId,
    getWindowBridge: () => windowBridge,
    getWorkspaceSession: () => workspaceSession,
    getWorkspacePanels: () => workspacePanels,
    getRibbonHistory: () => ribbonHistory,
    getDocRuns: () => docRunsUi,
    getHwpHost: () => hwpHost,
    getHwpSession: () => hwpSession,
    isComposing: () => docIme?.isComposing?.() === true,
    docTabStore,
    setStatusFeedback: (text) => setStatusFeedback(text),
  }) || null;
  host.__CONSORSOFFICE_DOC_SHARED_BUFFER__ = docSharedBuffer;
  ribbonHistory.addHistoryRecordCommittedListener?.((record) => docSharedBuffer?.onLocalUndoRecord?.(record));
  ribbonHistory.setOnBeforeHistoryStep?.(() => docSharedBuffer?.capturePreStepState?.() ?? null);
  ribbonHistory.setOnHistoryStepCompleted?.((direction, preState) => docSharedBuffer?.notifyHistoryStep?.(direction, preState));

  host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__ = host.__CONSORSOFFICE_CREATE_DOC_WINDOW_ACTIONS__?.({
    windowBridge,
    getActiveModule: () => activeModule,
    duplicateRecord: (id) => workspaceSession.duplicateRecord(id),
    ensureSharedGroup: () => docSharedBuffer?.ensureGroup?.() || "",
    isHwpPasswordProtected: () => hwpSession?.isPasswordProtected?.() ?? Promise.resolve(false),
    prepareHwpSharedGroup: async () => {
      const gid = docSharedBuffer?.ensureGroup?.() || "";
      if (gid) {
        const exported = await hwpSession?.exportSharedState?.().catch(() => null);
        if (exported) docSharedBuffer?.seedHwpState?.(exported);
      }
      return gid;
    },
    setStatusFeedback: (text) => setStatusFeedback(text),
  });

  slideStudio = host.__CONSORSOFFICE_CREATE_SLIDE_STUDIO__({
    document, invokeIpc, createEmptySlideStyleFields, slideDeckState, getActiveModule: () => activeModule,
    getActiveSlideIndex: () => activeSlideIndex, getPanels: () => workspacePanels,
    pushUndoSnapshot: ribbonHistory.pushUndoSnapshot,
    captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot,
    pushRawUndoSnapshot: ribbonHistory.pushRawUndoSnapshot,
    getHistoryMutationEpoch: ribbonHistory.getHistoryMutationEpoch,
    noteActivity: () => workspaceSession?.noteActivity(),
  });

  const fileOpen = host.__CONSORSOFFICE_CREATE_FILE_OPEN__({
    document, invokeIpc, pdfEdit, createEmptySlideStyleFields, getActiveModule: () => activeModule,
    getHwpSession: () => hwpSession,
    confirm: (kind) => desktopBridge.confirm(kind),
    onOpenRequest: () => windowBridge.requestOpenFile(),
    routeFile: (file) => windowBridge.routeFile(file),
    enqueueOp: enqueueWorkspaceHistoryOp, runExclusive: chainWorkspaceQueue,
    onOpenedClean: () => { docSharedBuffer?.leave?.(); copilotUi?.onDocumentOpened?.(); workspacePanels?.resetOutlineState?.(); workspacePanels?.renderModuleOutline?.(activeModule); host.__CONSORSOFFICE_SHEET_SPLIT__?.onDocumentOpened?.(); return windowBridge.isManaged() ? workspaceSession.markSaved() : undefined; },
    captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot,
    pushRawUndoSnapshot: ribbonHistory.pushRawUndoSnapshot,
    restoreWorkspaceSnapshot: ribbonHistory.restoreWorkspaceSnapshot,
    commitPendingSheetCell: (flush) => sheetController.commitPendingFocusedSheetCell(flush),
    restoreSheetView: () => sheetController.restoreView(),
    computeEvaluatedSheetStore: sheetStoreHelpers.computeEvaluatedSheetStore,
    replaceColumnWidths: (widths) => sheetController.replaceColumnWidths(widths), replaceSheetRules: (rules) => host.__CONSORSOFFICE_SHEET_RULES__.replaceAll(rules),
  });

  hwpHost = host.__CONSORSOFFICE_CREATE_HWP_HOST__({
    document, invokeIpc, getActiveModule: () => activeModule,
    shellShortcuts: workspaceSession.forwardedKeys(),
    onStateChange: () => workspaceSession.applyModuleContext(activeModule),
    canExportPdf: desktopBridge.isAvailable(),
    // The macOS desktop app draws the one menu bar natively, so the editor hides its own row (PD-396).
    hasNativeMenu: () => desktopBridge.isAvailable() && activeShortcutModifier === "⌘",
    systemFonts: desktopBridge.isAvailable() ? desktopBridge.systemFonts : null,
  });

  const hwpPrint = host.__CONSORSOFFICE_CREATE_HWP_PRINT__({ document, hwpHost, env: host, notify: (text) => setStatusFeedback(text), desktopBridge });

  const officePrint = host.__CONSORSOFFICE_CREATE_OFFICE_PRINT__({
    document, env: host, desktopBridge, invokeIpc, getActiveModule: () => activeModule, slideDeckState, sheetController, notify: (text) => setStatusFeedback(text),
    restoreDomChildren: host.__CONSORSOFFICE_SHEET_UTILS__.restoreDomChildren,
    getFileOpen: () => fileOpen,
    getHwpSession: () => hwpSession,
    getWorkspaceTools: () => workspacePanels,
    isDirty: () => workspaceSession?.isDirty?.() === true,
  });
  findReplace = host.__CONSORSOFFICE_CREATE_FIND_REPLACE__({
    document, env: host, getActiveModule: () => activeModule, setFeedback: (text) => setStatusFeedback(text),
    getBaseStudio: () => host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBaseStudio(),
    sheetDataStore, sheetController, sheetStoreHelpers, getActiveSheetName: () => activeSheetName, getActiveSheetCellRef: () => activeSheetCellRef,
    sheetHistory: ribbonHistory.sheetHistory, captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot, commitDeferredUndoSnapshot: ribbonHistory.commitDeferredUndoSnapshot,
    saveDocState: () => workspacePanels.saveActiveDocTabState(), noteActivity: () => workspaceSession.noteActivity(),
  });

  hwpSession = host.__CONSORSOFFICE_CREATE_HWP_SESSION__({
    document, hwpHost, invokeIpc, getActiveModule: () => activeModule,
    confirm: (kind) => desktopBridge.confirm(kind),
    activateHwp: () => ribbonHistory.activatePane("HWP"),
    deliverSavedFile: (base64, name, ext, options) => workspacePanels.deliverSavedFile(base64, name, ext, options),
    canRewriteSavedFile: () => desktopBridge.isAvailable(),
    abandonTrackedOpen: () => (desktopBridge.isAvailable() ? desktopBridge.windowCommand("abandonTrackedOpen", { keepRecent: true }) : Promise.resolve()),
    resolveBaseName: () => workspacePanels.resolveSaveFileBase("HWP"),
    pdfExport: desktopBridge.isAvailable() ? desktopBridge.pdfExport : null,
    getDocumentId: () => windowBridge.launch.windowId,
    setDocumentName: (name) => windowBridge.setDocumentName(name, "HWP"),
    onDirtyChange: (dirty) => workspaceSession.setExternalDirty(dirty),
    onDocumentReplaced: () => docSharedBuffer?.leave?.(),
    onSaved: (info) => {
      docSharedBuffer?.notifySaved?.({
        title: info?.title || windowBridge.getDocumentName("HWP"),
        savedAt: info?.savedAt || Date.now(),
        saveAs: Boolean(info?.saveAs),
      });
    },
    defaultNotice: host.__CONSORSOFFICE_HWP_HOST_CONSTANTS__.MSG_UNAVAILABLE,
  });

  host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance = windowBridge;

  // The editor's 파일 menu forwards shell commands (whitelisted in hwp-host.js); these run them.
  shellChrome = host.__CONSORSOFFICE_CREATE_SHELL_CHROME__({
    document, hwpHost, icons, ribbonState: localRibbonState,
    // Only macOS has a native menu bar that needs the window's state (PD-121).
    hasNativeMenu: () => activeShortcutModifier === "⌘",
    actions: {
      newDocument: () => windowBridge.newDocument("HWP"), openFile: () => fileOpen.openFilePicker(),
      openRecent: (id) => windowBridge.openRecent(id), recentDialog: () => windowBridge.chooseRecent(), save: () => saveWorkspaceDocument(),
      saveAs: (format) => hwpSession.saveAs(format), saveDistribution: () => hwpSession.saveAsDistribution?.(), importPdf: () => hwpSession.importPdfPicker(), exportPdf: () => hwpSession.exportPdf(), print: () => hwpPrint.print(), printPreview: () => host.__CONSORSOFFICE_PRINT_PREVIEW__?.toggle(),
      close: () => windowBridge.requestClose(),
      newWindow: () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-new-window"),
      arrangeHorizontal: () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-arrange-horizontal"),
      arrangeVertical: () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-arrange-vertical"),
      arrangeCascade: () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-arrange-cascade"),
      minimizeAll: () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-minimize-all"),
      windowList: () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-window-list"),
      switchWindows: (req) => {
        const frameRect = hwpHost.getFrame?.()?.getBoundingClientRect?.() || { left: 0, top: 0 };
        const hasPt = Number.isFinite(req?.anchorX) && Number.isFinite(req?.anchorY);
        const pt = hasPt ? { x: Math.round((frameRect.left || 0) + req.anchorX), y: Math.round((frameRect.top || 0) + req.anchorY) } : null;
        return host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.openSwitchWindowsMenu?.(null, pt);
      },
      focusWindow: async (windowId) => {
        const ok = await windowBridge.focusDocumentWindow(windowId);
        if (!ok) setStatusFeedback("선택한 창으로 전환하지 못했습니다");
        return ok;
      },
      refreshOpenWindows: async () => {
        const rows = await windowBridge.listDocumentWindows();
        if (Array.isArray(rows)) {
          await hwpHost.setShellContext({ openWindows: rows.slice(0, 9) });
        }
      },
      hwpUndo: () => docSharedBuffer?.performSharedHwpHistoryStep?.("undo"),
      hwpRedo: () => docSharedBuffer?.performSharedHwpHistoryStep?.("redo"),
    },
  });

  copilotUi = host.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document, invokeIpc, canStreamIpc, docTabStore, sheetDataStore, sheetRowCounts, slideDeckState,
    sheetHistory: ribbonHistory.sheetHistory, sheetStoreHelpers,
    getActiveModule: () => activeModule, getActiveSheetName: () => activeSheetName, getActiveSlideIndex: () => activeSlideIndex,
    getSheetController: () => sheetController, getWorkspacePanels: () => workspacePanels, getPdfEdit: () => pdfEdit, getHwpHost: () => hwpHost,
    getPdfRotationDeg: () => pdfRotationDeg, applyPdfRotationDom: (deg) => ribbonHistory.applyPdfRotationDom(deg),
    activatePane: (mod) => ribbonHistory.activatePane(mod), captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot,
    restoreWorkspaceSnapshot: ribbonHistory.restoreWorkspaceSnapshot, commitDeferredUndoSnapshot: ribbonHistory.commitDeferredUndoSnapshot,
    performWorkspaceUndo: () => ribbonHistory.performWorkspaceUndo(),
    getHistoryMutationEpoch: ribbonHistory.getHistoryMutationEpoch, beginHistoryGroup: ribbonHistory.beginHistoryGroup, endHistoryGroup: ribbonHistory.endHistoryGroup, setOnHistoryRecordCommitted: ribbonHistory.setOnHistoryRecordCommitted,
    noteActivity: () => workspaceSession?.noteActivity(), extractEditableDocumentText, localScrubPii, isImeComposing: docIme.isComposing, setStatusFeedback,
  });

  function setStatusFeedback(text) {
    const fb = document.getElementById("status-command-feedback");
    if (fb) fb.textContent = text;
  }

  function saveWorkspaceDocument(options) {
    return workspacePanels.saveActiveModuleDocument(options).then(async (saved) => {
      if (saved !== false) {
        await workspaceSession.markSaved();
        fileOpen.markModuleSaved();
        if (activeModule === "DOC" || activeModule === "SHEET" || activeModule === "SLIDE" || activeModule === "BASE" || activeModule === "BOARD" || activeModule === "PDF") {
          docSharedBuffer?.notifySaved?.({
            title: windowBridge.getDocumentName(activeModule),
            baseline: workspaceSession.getBaselineHash?.(),
            savedAt: Date.now(),
            saveAs: Boolean(options?.saveAs),
          });
        }
      }
      return saved;
    });
  }

  const DROP_HINT = "파일을 놓으면 문서를 엽니다";
  const appPalette = host.__CONSORSOFFICE_CREATE_APP_PALETTE__({
    document, ribbonCatalog,
    getActiveModule: () => activeModule,
    getActiveShortcutModifier: () => activeShortcutModifier,
    saveWorkspaceDocument, ribbonHistory, fileOpen, windowBridge,
    setStatusFeedback,
    runNativeMenu: (id) => runNativeMenu(id),
    runStudioCommand: (cmd) => workspacePanels.runStudioCommand(cmd),
    isDocImeComposing: () => docIme.isComposing(),
    handleWorkspaceShortcutKeydown: (e, modal, cmdSearchInput) => handleWorkspaceShortcutKeydown(e, modal, cmdSearchInput),
  });
  const togglePaletteModal = (modal, cmdSearchInput) => appPalette.togglePaletteModal(modal, cmdSearchInput);
  const setupCommandPaletteHandlers = () => appPalette.setupCommandPaletteHandlers();

  function setupRibbonChrome(boot) {
    activeShortcutModifier = workspaceSession.applyPlatformChrome(boot);
    shellChrome.setAppVersion(boot.appVersion);
    // Update notice: desktop app only (the shell does the checking).
    if (desktopBridge.isAvailable()) host.__CONSORSOFFICE_CREATE_UPDATE_NOTICE__({ document, bridge: desktopBridge, env: host }).bind();

    if (document.getElementById("app")?.dataset.windowKind !== "start") {
      ribbonHistory.applyModuleAccent(activeModule);
    }
    syncExternalZoom(localRibbonState.zoomPercent || 100);

    // Legacy single-page hosts seed the document name from the bootstrap payload; windows name themselves.
    if (!windowBridge.isManaged() && Array.isArray(boot.openTabs)) {
      const known = windowBridge.getTitles();
      for (const tab of boot.openTabs) {
        if (tab && typeof tab.title === "string" && !known[tab.module]) windowBridge.setDocumentName(tab.title, tab.module);
      }
    }
  }

  function syncExternalZoom(pct) {
    const zoomRange = host.__CONSORSOFFICE_ZOOM_RANGE__;
    const { min, max } = zoomRange.rangeOf(activeModule);
    const nextZoom = Math.max(min, Math.min(max, Math.round(Number(pct) || 100)));
    localRibbonState.zoomPercent = nextZoom;
    const zoomLabel = document.getElementById("status-zoom-label");
    if (zoomLabel) zoomLabel.textContent = nextZoom + "%";
    const zoomSlider = document.getElementById("status-zoom-slider");
    zoomRange.syncSlider(zoomSlider, activeModule);
    if (zoomSlider) zoomSlider.value = String(nextZoom);
    return nextZoom;
  }

  // The width the slide column has for its stage, in px. CSS lengths in a zoomed element are divided by the zoom, so the
  // fit width is measured outside the stage and handed in as a px variable; the column stays the same however the stage zooms.
  function syncSlideStageMaxWidth() {
    const main = document.querySelector(".slide-main-col");
    if (!main || !(main.clientWidth > 0)) return;
    const cs = host.getComputedStyle?.(main);
    const padding = (Number.parseFloat(cs?.paddingLeft) || 0) + (Number.parseFloat(cs?.paddingRight) || 0);
    const available = Math.max(320, Math.floor(main.clientWidth - padding)) + "px";
    if (main.style.getPropertyValue("--slide-stage-max-width") !== available) main.style.setProperty("--slide-stage-max-width", available);
  }

  function clearSlideScale(slideStage) {
    if (!slideStage) return;
    slideStage.style.zoom = "";
    slideStage.style.removeProperty("--slide-scale");
    slideStage.style.transform = "";
    delete slideStage.dataset.zoomFit;
  }

  function applySlideScale(nextZoom, fitMode) {
    const slideStage = document.getElementById("slide-stage-box");
    if (!slideStage) return;
    slideStage.style.zoom = "";
    if (nextZoom === 100) {
      slideStage.style.removeProperty("--slide-scale");
      slideStage.style.transform = "";
    } else {
      const factor = nextZoom / 100;
      slideStage.style.setProperty("--slide-scale", String(factor));
      slideStage.style.transform = `scale(${factor})`;
    }
    if (fitMode) slideStage.dataset.zoomFit = fitMode;
    else delete slideStage.dataset.zoomFit;
  }

  // The stage that takes the zoom of a module: the canvas for DOC/SHEET, the slide stage alone for SLIDE so the rail, padding
  // and notes stay at their size. The slide stage is scaled around its top-left corner, so it stays where it is visible and
  // the scroll offsets of its column keep their values.
  function applyZoomTarget(nextZoom, fitMode, mod = activeModule) {
    const canvas = document.querySelector(".canvas-stage");
    const slideStage = document.getElementById("slide-stage-box");
    if (mod === "SLIDE") {
      if (canvas) { canvas.style.zoom = ""; delete canvas.dataset.zoomFit; }
      if (!slideStage) return;
      syncSlideStageMaxWidth();
      applySlideScale(nextZoom, fitMode);
      return;
    }
    clearSlideScale(slideStage);
    if (canvas) {
      canvas.style.zoom = nextZoom + "%";
      if (fitMode) canvas.dataset.zoomFit = fitMode;
      else delete canvas.dataset.zoomFit;
    }
  }

  function syncZoomTargetForModule(mod) {
    const canvas = document.querySelector(".canvas-stage");
    const slideStage = document.getElementById("slide-stage-box");
    if (!canvas || !slideStage) return;
    if (mod === "SLIDE") {
      const canvasZoom = canvas.style.zoom;
      canvas.style.zoom = "";
      delete canvas.dataset.zoomFit;
      syncSlideStageMaxWidth();
      const slideScale = Number.parseFloat(slideStage.style.getPropertyValue("--slide-scale") || "");
      if (!(slideScale > 0) && canvasZoom) {
        const pct = Number.parseFloat(canvasZoom);
        if (Number.isFinite(pct) && pct > 0) applySlideScale(pct, null);
      }
    } else {
      const slideScale = Number.parseFloat(slideStage.style.getPropertyValue("--slide-scale") || "");
      clearSlideScale(slideStage);
      if (slideScale > 0) {
        const pct = Math.round(slideScale * 100);
        if (pct !== 100) canvas.style.zoom = pct + "%";
      }
    }
  }

  function applyZoomPercent(pct, fitMode) {
    const nextZoom = syncExternalZoom(pct);
    if (activeModule === "BOARD") {
      const canvas = document.querySelector(".canvas-stage");
      if (canvas) { canvas.style.zoom = ""; delete canvas.dataset.zoomFit; }
      clearSlideScale(document.getElementById("slide-stage-box"));
      host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.()?.setZoom?.(nextZoom, { syncHost: false });
      return;
    }
    if (activeModule === "PDF" && pdfWindowSplit?.isActive?.()) {
      clearSlideScale(document.getElementById("slide-stage-box"));
      pdfWindowSplit.applyZoom(nextZoom, fitMode);
      return;
    }
    applyZoomTarget(nextZoom, fitMode);
    docRunsUi?.syncRuler?.(nextZoom / 100); host.__CONSORSOFFICE_DOC_READING_MODE__?.sync?.();
  }

  function applyZoomStepDelta(delta) {
    applyZoomPercent(host.__CONSORSOFFICE_ZOOM_RANGE__.step(activeModule, Number(localRibbonState.zoomPercent || 100), delta));
  }
  // The sheet's view restores a sheet's own zoom through this (`sheet-view-live.js`) and BOARD shares it too; `zoom-range.js` adds `scale`, `toLayout`, `screenRect`.
  host.__CONSORSOFFICE_ZOOM__ = Object.assign(host.__CONSORSOFFICE_ZOOM__ || {}, { apply: applyZoomPercent, syncExternal: syncExternalZoom, current: () => Number(localRibbonState.zoomPercent || 100), syncTarget: syncZoomTargetForModule });

  function setupStaticNavigationHandlers() {
    const zoomOutBtn = document.getElementById("btn-zoom-out");
    const zoomInBtn = document.getElementById("btn-zoom-in");
    if (zoomOutBtn) {
      zoomOutBtn.addEventListener("click", () => applyZoomStepDelta(-1));
    }
    if (zoomInBtn) {
      zoomInBtn.addEventListener("click", () => applyZoomStepDelta(1));
    }
    workspacePanels.setupStudioChromeControls(
      applyZoomPercent,
      (cmd) => {
        if (cmd === "doc-ruler") {
          host.__CONSORSOFFICE_RIBBON_TABS__?.runAction?.("doc-ruler");
          return;
        }
        if (cmd === "view-zoom" && !RIBBON_CATEGORY_TOOLS[activeModule]) {
          applyZoomPercent(100);
          return;
        }
        const modPrefix = getRibbonModulePrefix(activeModule);
        const fullCmd =
          host.__CONSORSOFFICE_RIBBON_CATALOG__.resolveMenuCommand(cmd, activeModule) ||
          (cmd.startsWith("doc-") || cmd.startsWith("hwp-") ? cmd : modPrefix + "-" + cmd);
        void ribbonHistory.executeTrackedRibbonCommand(fullCmd).catch(() => {});
      },
      {
        save: () => void saveWorkspaceDocument().catch(() => {}),
        saveAs: () => void saveWorkspaceDocument({ saveAs: true }).catch(() => {}),
        undo: () => void ribbonHistory.performWorkspaceUndo().catch(() => {}),
        redo: () => void ribbonHistory.performWorkspaceRedo().catch(() => {}),
        benchmark: () => void workspacePanels.runBenchmarkAction().catch(() => {}),
        ...(({ find, replace, print }) => ({ find, replace, print }))(shortcutActions()),
      }
    );
  }

  function whenDialogHydrated(id, fn) {
    const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
    if (lazy?.onHydrate) lazy.onHydrate(id, fn, document);
    else fn();
  }

  function setupPanelAndThemeActions() {
    whenDialogHydrated("bench-dialog", () => {
      document.getElementById("btn-run-benchmark")?.addEventListener("click", () => void workspacePanels.runBenchmarkAction().catch(() => {}));
    });

    document.querySelectorAll("[data-theme-mode-choice]").forEach((item) => {
      item.addEventListener("click", () => {
        void ribbonHistory
          .enqueueWorkspaceHistoryOp(async () => {
            ribbonHistory.pushUndoSnapshot(false);
            host.__CONSORSOFFICE_THEME__.setMode(item.dataset.themeModeChoice);
          })
          .catch(() => {});
      });
    });

    const themeBtn = document.getElementById("btn-theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        void ribbonHistory
          .enqueueWorkspaceHistoryOp(async () => {
            await sheetController.commitPendingFocusedSheetCell(true);
            ribbonHistory.pushUndoSnapshot(false);
            host.__CONSORSOFFICE_THEME__.toggle();
            sheetController.refreshFocusedSheetCellPendingSnapshot();
          })
          .catch(() => {});
      });
    }
  }

  function getRibbonModulePrefix(mod) {
    return mod === "DOC" || mod === "CONV" ? "document" : String(mod || "DOC").toLowerCase();
  }

  function toggleDocTableCellMerge(mergeBtn) {
    const tbody = document.getElementById("doc-table-body");
    if (!tbody) return;
    const sumRow = document.getElementById("doc-table-sum-row");
    const cells = sumRow ? sumRow.querySelectorAll("td") : tbody.querySelectorAll("tr td");
    if (cells.length < 2) return;
    ribbonHistory.pushUndoSnapshot(false);
    const isMerged = cells[0].colSpan > 1;
    cells[0].colSpan = isMerged ? 1 : 2;
    cells[1].hidden = !isMerged;
    mergeBtn.textContent = isMerged ? "셀 병합 토글" : "셀 병합 해제";
    workspacePanels.saveActiveDocTabState();
    const fb = document.getElementById("status-command-feedback");
    if (fb) fb.textContent = isMerged ? "문서 표 셀 분할 완료" : "문서 표 셀 합치기 완료";
  }

  function handleDocEditorTableClick(e) {
    if ((activeModule !== "DOC" && activeModule !== "HWP") || host.__CONSORSOFFICE_DOC_READING_MODE__?.isOpen?.()) return;
    if (activeModule === "DOC" && host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(document.getElementById("doc-editor"))) {
      if (e.target.closest("#btn-doc-add-row, #btn-doc-merge-toggle, #btn-doc-eval-table")) {
        setStatusFeedback("편집 제한이 적용된 문서입니다");
      }
      return;
    }
    if (e.target.closest("#btn-doc-add-row")) {
      ribbonHistory.pushUndoSnapshot(false);
      workspacePanels.appendDocTableRow();
      workspacePanels.saveActiveDocTabState();
      return;
    }
    const mergeBtn = e.target.closest("#btn-doc-merge-toggle");
    if (mergeBtn) {
      toggleDocTableCellMerge(mergeBtn);
      return;
    }
    if (e.target.closest("#btn-doc-eval-table")) {
      workspacePanels.computeDocTableSummary();
      workspacePanels.saveActiveDocTabState();
    }
  }

  function setupDocTableAndSheetTabHandlers() {
    [
      ["btn-stylebar-bold", "bold"],
      ["btn-stylebar-italic", "italic"],
      ["btn-stylebar-underline", "underline"],
    ].forEach(([btnId, cmdSuffix]) => {
      const btn = document.getElementById(btnId);
      if (btn) {
        btn.addEventListener("click", () => {
          const modPrefix = getRibbonModulePrefix(activeModule);
          void ribbonHistory
            .executeTrackedRibbonCommand(modPrefix + "-home-" + cmdSuffix)
            .catch(() => {});
        });
      }
    });
    const docEditor = document.getElementById("doc-editor");
    if (docEditor) {
      docEditor.addEventListener("click", handleDocEditorTableClick);
    }

    const sheetTabBar = document.getElementById("sheet-tab-bar");
    const addSheetBtn = document.getElementById("btn-add-sheet-tab");
    if (sheetTabBar) {
      sheetTabBar.addEventListener("click", (e) => {
        const btn = e.target.closest(".sheet-tab-btn");
        if (!btn || btn.id === "btn-add-sheet-tab") return;
        const rawAttr = btn.dataset.sheetTab;
        const targetSheet =
          rawAttr !== undefined && rawAttr.trim().length > 0 ? rawAttr : "Sheet1";
        void sheetController.clickSheetTab(targetSheet, { shiftKey: Boolean(e.shiftKey), ctrlKey: Boolean(e.ctrlKey || e.metaKey) }).catch(() => {});
      });
      const nav = (kind) => {
        const buttons = [...sheetTabBar.querySelectorAll(".sheet-tab-btn[data-sheet-tab]")].filter((b) => !b.hidden);
        const at = buttons.findIndex((b) => b.classList.contains("active"));
        if (at < 0) return;
        const next = kind === "first" ? 0 : kind === "last" ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, at + (kind === "prev" ? -1 : 1)));
        if (next === at) return;
        const rawAttr = buttons[next].dataset.sheetTab;
        const targetSheet = rawAttr !== undefined && rawAttr.trim().length > 0 ? rawAttr : "Sheet1";
        void sheetController.clickSheetTab(targetSheet, {}).catch(() => {});
      };
      const navButtons = {
        "btn-sheet-first-tab": "first",
        "btn-sheet-prev-tab": "prev",
        "btn-sheet-next-tab": "next",
        "btn-sheet-last-tab": "last",
      };
      for (const [id, kind] of Object.entries(navButtons)) {
        document.getElementById(id)?.addEventListener("click", () => nav(kind));
      }
    }
    // The add button puts a new sheet after the last one (the tab menu's insert puts it before a tab).
    addSheetBtn?.addEventListener("click", () => void sheetController.runSheetStructure("tab-add").catch(() => {}));
  }

  // A failure the transport has not shown yet (everything but the engine request itself).
  function reportConvertFailure(err) {
    if (err?.reported) return;
    const text = "변환 실패: " + (err?.message || String(err));
    const box = document.getElementById("conv-result-box");
    if (box) box.textContent = text;
    setStatusFeedback(text);
  }

  function setupSheetAndConverterHandlers() {
    const btnConvert = document.getElementById("btn-run-convert");
    if (btnConvert) {
      btnConvert.addEventListener("click", () => {
        const runConvert = () =>
          ribbonHistory.enqueueWorkspaceHistoryOp(async () => {
            await sheetController.commitPendingFocusedSheetCell(true);
            const src = document.getElementById("conv-src-fmt").value;
            const dst = document.getElementById("conv-dst-fmt").value;
            const input = await workspacePanels.resolveConverterInput(src);
            const box = document.getElementById("conv-result-box");
            if (input.problem) {
              if (box) box.textContent = "원본 파일을 사용할 수 없습니다: " + input.problem;
              return;
            }
            const convTitle = input.title ?? "통합_변환_문서";
            const res = await workspacePanels.convertAskingPasswordLoss({ sourceFormat: input.srcFormat, targetFormat: dst, title: convTitle, ...input.content });
            if (res?.cancelled) {
              if (box) box.textContent = "변환 취소: 암호 없이 저장하지 않았습니다";
              return;
            }
            if (!res || res.status !== "OK") {
              throw new Error(res?.message || res?.error || "변환 결과가 비어 있습니다");
            }
            const limitedWithoutBytes = res.compatibility === "limited" && !res.convertedBase64;
            if (!res.convertedBase64 && !limitedWithoutBytes) {
              throw new Error(res?.message || res?.error || "변환 결과가 비어 있습니다");
            }
            const delivery = await workspacePanels.deliverSavedFile(res.convertedBase64, convTitle, dst, { inPlace: false, exportOnly: true });
            if (!delivery?.ok && !delivery?.cancelled && !limitedWithoutBytes) {
              throw new Error(delivery?.error || "파일 다운로드를 시작하지 못했습니다");
            }
            if (box) {
              const srcTxt = `${res.sourceFormat.toUpperCase()} (${res.sourceBytes}B)`;
              const dstTxt = `${res.targetFormat.toUpperCase()} (${res.outputBytes}B)`;
              const statusLabel = limitedWithoutBytes ? "변환 제한" : "변환 완료";
              const limited = res.compatibility === "limited" ? " · 호환성 제한: " + (res.compatibilityWarning || "") : "";
              const notes = Array.isArray(res.warnings) && res.warnings.length > 0 ? " · 참고: " + res.warnings.join(" ") : "";
              box.textContent = `${statusLabel}: ${srcTxt} → ${dstTxt}${limited}${notes}${workspacePanels.describeDeliveryFailure(delivery, " · ")}`;
            }
          });
        void runConvert().catch(reportConvertFailure);
      });
    }

    const sheetPane = document.getElementById("pane-sheet");
    if (sheetPane) sheetController.bindSheetCellEvents(sheetPane);
    const evalBtn = document.getElementById("btn-eval-formula");
    const formulaInputEl = document.getElementById("formula-input");
    if (formulaInputEl && evalBtn) {
      formulaInputEl.addEventListener("keydown", (ev) => {
        if (sheetController.handleFormulaBarKey(ev)) return;
        if (ev.key === "Enter") { ev.preventDefault(); evalBtn.click(); }
      });
    }
    if (evalBtn) evalBtn.addEventListener("click", () => { void sheetController.evaluateActiveSheetFormulaBar(true).catch(() => {}); });
    document.getElementById("btn-formula-cancel")?.addEventListener("click", () => sheetController.cancelFormulaBarEdit?.());
  }

  function setupSlideAndPdfHandlers() {
    ribbonHistory.bindPdfHighlightDialog();
    document.getElementById("btn-add-slide")?.addEventListener("click", () => slideStudio.addSlide());
    const slideStageBox = document.getElementById("slide-stage-box");
    if (slideStageBox) {
      slideStageBox.addEventListener("pointermove", (ev) => {
        if (!slideLaserActive) return;
        const dot = document.getElementById("slide-laser-dot");
        if (!dot) return;
        const zoom = host.__CONSORSOFFICE_ZOOM__, rect = zoom.screenRect(slideStageBox);
        const x = Math.max(8, Math.min(zoom.toLayout(rect.width) - 8, zoom.toLayout(ev.clientX - rect.left)));
        const y = Math.max(8, Math.min(zoom.toLayout(rect.height) - 8, zoom.toLayout(ev.clientY - rect.top)));
        dot.style.left = x + "px";
        dot.style.top = y + "px";
      });
    }
    const btnSlideLaser = document.getElementById("btn-slide-laser");
    if (btnSlideLaser) {
      btnSlideLaser.addEventListener("click", () => {
        slideLaserActive = !slideLaserActive;
        const dot = document.getElementById("slide-laser-dot");
        if (dot) dot.hidden = !slideLaserActive;
        const label = slideLaserActive ? "레이저 포인터: 켬" : "레이저 포인터: 끔";
        btnSlideLaser.title = label;
        btnSlideLaser.setAttribute("aria-pressed", String(slideLaserActive));
      });
    }

    const btnPdfRotate = document.getElementById("btn-pdf-rotate");
    if (btnPdfRotate) {
      btnPdfRotate.addEventListener("click", () => {
        void ribbonHistory
          .executeTrackedRibbonCommand("pdf-mod-rotate", { skipFeedback: true })
          .catch(() => {});
      });
    }
    document.getElementById("btn-pdf-form-toggle")?.addEventListener("click", () => workspacePanels.togglePdfFormPanel());
    const btnPdfApply = document.getElementById("btn-pdf-apply");
    if (btnPdfApply) {
      btnPdfApply.addEventListener("click", () => {
        void ribbonHistory
          .enqueueWorkspaceHistoryOp(() => {
            ribbonHistory.pushUndoSnapshot(false);
            workspacePanels.applyPdfStudioFormState();
            const note = pdfEdit.noteApplied();
            if (note) setStatusFeedback(note);
          })
          .catch(() => {});
      });
    }
    document.getElementById("btn-pdf-prev-page")?.addEventListener("click", () => {
      pdfWindowSplit?.stepPage?.(-1);
    });
    document.getElementById("btn-pdf-next-page")?.addEventListener("click", () => {
      pdfWindowSplit?.stepPage?.(1);
    });
    document.getElementById("btn-pdf-split")?.addEventListener("click", () => {
      pdfWindowSplit?.toggleSplit?.();
    });
    document.getElementById("btn-pdf-spreadsheet-split")?.addEventListener("click", () => {
      pdfWindowSplit?.toggleSpreadsheetSplit?.();
    });
    document.getElementById("btn-pdf-remove-split")?.addEventListener("click", () => {
      pdfWindowSplit?.removeSplit?.();
    });
    document.getElementById("btn-pdf-new-window")?.addEventListener("click", () => {
      host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-new-window");
    });
    const btnPdfSwitchWindows = document.getElementById("btn-pdf-switch-windows");
    if (btnPdfSwitchWindows) {
      btnPdfSwitchWindows.addEventListener("click", () => {
        void host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.openSwitchWindowsMenu?.(btnPdfSwitchWindows);
      });
    }
  }

  function setupSmartAndSecurityHandlers() {
    const editor = document.getElementById("doc-editor");
    if (editor) {
      docIme.bind(editor);
      workspacePanels.bindDocOverwriteListener(editor);
      editor.addEventListener("focus", () => workspacePanels.saveActiveDocTabState());
      editor.addEventListener("blur", () => workspacePanels.saveActiveDocTabState());
      editor.addEventListener("click", (ev) => {
        const block = workspacePanels.findEditableDocBlock(ev.target, editor);
        if (block) workspacePanels.setActiveDocBlock(block);
      });
      workspacePanels.computeSmartStats();
    }

    whenDialogHydrated("smart-dialog", () => document.getElementById("btn-smart-diagnose")?.addEventListener("click", () => void workspacePanels.runSmartDiagnoseAction().catch(() => {})));
    whenDialogHydrated("security-dialog", () => (document.getElementById("btn-run-security-audit") || document.getElementById("btn-security-audit"))?.addEventListener("click", () => void workspacePanels.runSecurityAuditAction().catch(() => {})));
    whenDialogHydrated("pii-dialog", () => document.getElementById("btn-scrub-pii")?.addEventListener("click", () => void workspacePanels.runPiiScrubAction(true).catch(() => {})));
  }

  // Print and find belong to the module in front: the Hangul editor has its own, document, sheet and base use the find dialog, other modules keep the palette on Ctrl+F.
  function printActiveModule() {
    if (activeModule === "HWP") return hwpPrint.print();
    return officePrint.isSupported(activeModule) ? officePrint.print() : Promise.reject(new Error("현재 창에서는 인쇄를 지원하지 않습니다."));
  }

  function findActiveModule(mode) {
    if (activeModule === "HWP" && hwpHost.isEmbedActive()) {
      void hwpHost.call("automation.execute", { id: mode === "find" ? "edit:find" : "edit:find-replace", allowDialog: true }).catch(() => {});
    } else if (!findReplace.open(mode) && mode === "find") togglePaletteModal(document.getElementById("cmd-palette-modal"), document.getElementById("cmd-search-input"));
  }

  // Dispatch is driven by ribbonCatalog.WORKSPACE_SHORTCUT_BINDINGS so every advertised label
  // has exactly one handler here; unlisted (browser-reserved) combos are never intercepted.
  function shortcutActions(modal, cmdSearchInput) {
    return {
      "slide-show-start": () => slideStudio.startShow(false),
      "slide-show-current": () => slideStudio.startShow(true),
      "slide-move-up": () => slideStudio.moveUp(),
      "slide-move-down": () => slideStudio.moveDown(),
      "slide-delete": () => slideStudio.removeSlide(),
      "slide-group": () => slideStudio.runAct("group"),
      "slide-ungroup": () => slideStudio.runAct("ungroup"), ...host.__CONSORSOFFICE_PAGES_COMMANDS__.shortcutActions(runNativeMenu), ...host.__CONSORSOFFICE_DOC_TEXT_CASE__.shortcutActions(), palette: () => togglePaletteModal(modal, cmdSearchInput),
      "slide-format-copy": () => slideStudio.runAct("format-copy"),
      "slide-format-paste": () => slideStudio.runAct("format-paste"),
      "slide-font-grow": () => slideStudio.runAct("font-grow"), "slide-font-shrink": () => slideStudio.runAct("font-shrink"),
      "copilot-toggle": () => copilotUi.toggle(), "copilot-inline": () => copilotUi.openInlineEdit?.(),
      "file-open": () => fileOpen.openFilePicker(),
      "recent-dialog": () => void windowBridge.chooseRecent().catch(() => {}),
      "file-new": () => {
        const rawKind = host.__CONSORSOFFICE_MENU_KINDS__?.menuKindOf?.(activeModule, document);
        const targetKind = rawKind === "START" ? "DOC" : (rawKind || activeModule);
        return void windowBridge.newDocument(targetKind).catch((err) => setStatusFeedback(err?.message || String(err)));
      },
      "window-close": () => void windowBridge.requestClose().catch(() => {}),
      "app-quit": () => void windowBridge.requestQuit().catch(() => {}),
      print: () => void printActiveModule().catch((err) => setStatusFeedback(err?.message || String(err))),
      find: () => findActiveModule("find"),
      replace: () => findActiveModule("replace"),
      "sheet-goto": () => document.querySelector('#menu-bar .md-item[data-sheet-act="goto"]')?.click(),
      "hwp-export-pdf": () => void hwpSession.exportPdf(),
      "hwp-save-distribution": () => void hwpSession.saveAsDistribution?.(),
      "hwp-import-pdf": () => void hwpSession.importPdfPicker?.(),
      "studio-save": () => void saveWorkspaceDocument().catch(() => {}),
      "file-save-as": () => (activeModule === "HWP" && hwpHost.isEmbedActive() ? void hwpSession.saveAs("hwp") : void saveWorkspaceDocument({ saveAs: true }).catch(() => {})),
      "zoom-in": () => void runNativeMenu("view:zoom-in"),
      "zoom-out": () => void runNativeMenu("view:zoom-out"),
      "studio-undo": () => void ribbonHistory.performWorkspaceUndo().catch(() => {}),
      "studio-redo": () => void ribbonHistory.performWorkspaceRedo().catch(() => {}),
      "help-dialog": () => helpDialog?.open?.(),
      ribbon: (suffix) => {
        if (suffix === "view-zoom" && !RIBBON_CATEGORY_TOOLS[activeModule]) {
          applyZoomPercent(100);
          return;
        }
        const fullCmd = getRibbonModulePrefix(activeModule) + "-" + suffix;
        void ribbonHistory.executeTrackedRibbonCommand(fullCmd).catch(() => {});
      },
    };
  }

  function handleWorkspaceShortcutKeydown(e, modal, cmdSearchInput) {
    if (e.key === "F1" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault?.();
      helpDialog?.open?.();
      return;
    }
    if (slideStudio.handleKeydown(e)) return;
    workspaceSession.handleShortcutKeydown(e, shortcutActions(modal, cmdSearchInput));
  }

  // The native menu bar (PD-102) runs the same actions as the keyboard, the page's own menu items and two menu-only ones.
  function runNativeMenu(id) {
    host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
    const modal = document.getElementById("cmd-palette-modal");
    const input = document.getElementById("cmd-search-input");
    const menuTable = host.__CONSORSOFFICE_NATIVE_MENU_TABLE__;
    const { EMBED_EDITOR_COMMANDS, TEXT_FIELD_EDIT_COMMANDS } = menuTable;
    const field = document.activeElement;
    const inlineCutCopy = (activeModule === "BOARD" || activeModule === "SLIDE") && (id === "edit:cut" || id === "edit:copy");
    const ceAttr = inlineCutCopy ? field?.closest?.("[contenteditable]")?.getAttribute?.("contenteditable") : null;
    const inInline = inlineCutCopy && Boolean(field?.isContentEditable || ceAttr === "" || ceAttr === "true" || ceAttr === "plaintext-only");
    if (Object.hasOwn(TEXT_FIELD_EDIT_COMMANDS, id) && (field?.tagName === "INPUT" || field?.tagName === "TEXTAREA" || inInline)) {
      workspaceSession.execTextFieldEdit(TEXT_FIELD_EDIT_COMMANDS[id]);
      return true;
    }
    if (activeModule === "PDF") {
      if (id === "edit:copy") {
        const copied = workspaceSession.execTextFieldEdit("copy");
        setStatusFeedback(copied ? "선택 영역 복사 완료" : "복사할 텍스트를 먼저 선택하세요");
        return true;
      }
      if (id === "edit:cut") {
        setStatusFeedback("PDF 본문에서는 잘라내기를 사용할 수 없습니다");
        return true;
      }
      if (id === "edit:paste") {
        setStatusFeedback("PDF 본문에서는 붙여넣기를 사용할 수 없습니다");
        return true;
      }
    }
    if (id === "tool:palette" && modal?.open) { togglePaletteModal(modal, input); return true; }
    if (!menuTable.allowsNativeMenuContext(id, document, modal, activeModule)) return false;
    if (id === "view:toolbar-labels") { shellChrome.toggleToolbarLabels?.(); return true; }
    // Inside the Hangul editor the zoom and cell items are the editor's own commands (a command it
    // cannot run right now, such as merging without selected cells, is refused by the editor and ignored).
    const editorCommand = (menuId) => {
      if (activeModule !== "HWP" || !hwpHost.isEmbedActive()) return false;
      if ((menuId === "edit:undo" || menuId === "edit:redo") && docSharedBuffer?.isShared?.("HWP")) {
        void docSharedBuffer.performSharedHwpHistoryStep(menuId === "edit:undo" ? "undo" : "redo").catch(() => {});
        return true;
      }
      void hwpHost.call("automation.execute", { id: EMBED_EDITOR_COMMANDS[menuId], allowDialog: true }).catch(() => {});
      return true;
    };
    if (Object.hasOwn(EMBED_EDITOR_COMMANDS, id) && editorCommand(id)) {
      return true;
    }
    const actions = {
      ...shortcutActions(modal, input),
      ...host.__CONSORSOFFICE_NATIVE_MENU_TABLE__.pageMenuActions(document),
      "hwp-editor": (_argument, menuId) => void editorCommand(menuId),
      about: () => shellChrome.openAbout(),
    };
    return host.__CONSORSOFFICE_NATIVE_MENU_TABLE__.runNativeMenuAction(id, actions);
  }
  host.__CONSORSOFFICE_NATIVE_MENU__ = (id) => runNativeMenu(String(id));
  // The shell reports open failures and the drag hint here (`window_commands.rs`); they show as the shared toast.
  host.__CONSORSOFFICE_NOTICE__ = (message) => shellChrome.toast(message);
  // The shell calls these (no argument) while a droppable file is dragged over the window (PD-124): the
  // document area gets the reference app's `drag-over` look, in the editor's own container for the Hangul editor.
  const setDragOver = (active) => {
    if (active) setStatusFeedback(DROP_HINT);
    if (activeModule === "HWP" && hwpHost.isEmbedActive()) return void hwpHost.setDragOver(active);
    for (const pane of document.querySelectorAll(".editor-pane")) pane.classList.toggle("drag-over", active);
  };
  host.__CONSORSOFFICE_DRAG_ON__ = () => setDragOver(true);
  host.__CONSORSOFFICE_DRAG_OFF__ = () => setDragOver(false);
  // The shell calls this (no argument) when another window changed the recent list (PD-127).
  host.__CONSORSOFFICE_RECENTS_CHANGED__ = () => void windowBridge.refreshRecents().then((entries) => shellChrome.pushRecents(entries));

  // Combos forwarded by the embedded HWP editor run the same actions as the keyboard.
  function handleForwardedShortcut(combo) {
    const modal = document.getElementById("cmd-palette-modal");
    const input = document.getElementById("cmd-search-input");
    workspaceSession.runForwardedShortcut(combo, shortcutActions(modal, input));
  }

  host.__CONSORSOFFICE_ACTIVATE_MODULE__ = (mod) => ribbonHistory.activatePane(mod);
  host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__ = (isRibbon = false) => ribbonHistory.captureWorkspaceSnapshot(isRibbon);
  host.__CONSORSOFFICE_RESTORE_SNAPSHOT__ = (snap, backendSyncRes, options) => ribbonHistory.restoreWorkspaceSnapshot(snap, backendSyncRes, options);

  host.__CONSORSOFFICE_OFFICE_OPTIONS__?.registerRuntime?.({
    getActiveModule: () => activeModule,
    getActiveSheetName: () => activeSheetName,
    getSheetController: () => sheetController,
    getSheetDataStore: () => sheetDataStore,
    getSheetRowCounts: () => sheetRowCounts,
    getSlideDeckState: () => slideDeckState,
    getSlideStudio: () => slideStudio,
    getWorkspaceHistory: () => ({
      setMaxSteps: (limit) => ribbonHistory.setMaxSteps?.(limit),
      enforceStepCaps: () => ribbonHistory.enforceStepCaps?.(),
    }),
    setStatusFeedback,
  });

  async function initWorkspace() {
    let isStartScreen = false;
    try {
      icons.applyIcons(document);
      host.__CONSORSOFFICE_CUSTOM_SELECT__.enhanceCustomSelects(document);
      host.__CONSORSOFFICE_NUMBER_STEPPER__.enhanceNumberFields(document);
      host.__CONSORSOFFICE_COLOR_PICKER__.enhanceDialogColorPickers(document);
      void shellChrome.applyStoredTheme();
      shellChrome.bind();
      copilotUi.bind();
      findReplace.bind();
      workspacePanels.ensureDefaultDocTabStore();
      sheetDataStore.Sheet1 = snapshotDomSheetCells();
      sheetRowCounts.Sheet1 = sheetController.getSheetRowCount("Sheet1");
      sheetRowCounts.Sheet2 = sheetController.getSheetRowCount("Sheet2");
      setupStaticNavigationHandlers();
      setupPanelAndThemeActions();
      setupDocTableAndSheetTabHandlers();
      docRunsUi.bind(); docLink.bind(); docPaste.bind(); docToc.bind(); docTable.bind(); docPageSetup.bind();
      const docContextMenu = host.__CONSORSOFFICE_CREATE_DOC_CONTEXT_MENU__?.({
        document, env: host, getActiveModule: () => activeModule,
        getDocRuns: () => docRunsUi, getDocTable: () => docTable, getDocLink: () => docLink,
        runClipboardCommand: (cmd, withUndo) => workspaceSession.runClipboardCommand(cmd, withUndo),
        captureWorkspaceSnapshot: ribbonHistory.captureWorkspaceSnapshot,
        commitDeferredUndoSnapshot: ribbonHistory.commitDeferredUndoSnapshot,
        saveActiveDocTabState: () => workspacePanels.saveActiveDocTabState(),
        setFeedback: (text) => setStatusFeedback(text),
      });
      docContextMenu?.bind?.();
      host.__CONSORSOFFICE_COMMAND_REGISTRY__?.register?.("doc.text-direction", () => docContextMenu?.toggleTextDirection?.(), { label: "텍스트 방향" });
      host.__CONSORSOFFICE_COMMAND_REGISTRY__?.register?.("doc.view-ribbon", () => ribbonHistory.executeTrackedRibbonCommand("document-view-ribbon"), { label: "리본 접기·펼치기" });
      docPages.attach(document.getElementById("doc-editor")); docPageFrame.attach(document.getElementById("doc-editor"), docPages);
      setupSheetAndConverterHandlers();
      setupSlideAndPdfHandlers();
      pdfStudio = host.__CONSORSOFFICE_CREATE_PDF_STUDIO__?.({
        document,
        pdfEdit,
        ribbonHistory,
        getCurrentPage: () => workspacePanels.getPdfCurrentPage?.() || 1,
        setStatusFeedback,
      }) || null;
      pdfStudio?.bind?.();
      helpDialog = host.__CONSORSOFFICE_CREATE_HELP_DIALOG__?.({
        document,
        shellChrome,
      }) || null;
      helpDialog?.bind?.();
      overviewRuler = host.__CONSORSOFFICE_CREATE_COPILOT_OVERVIEW_RULER__?.({
        document,
        getSheetController: () => sheetController,
        setStatusFeedback,
      }) || null;
      overviewRuler?.bind?.();
      setupSmartAndSecurityHandlers();
      setupCommandPaletteHandlers();
      syncSlideStageMaxWidth();
      host.addEventListener?.("resize", syncSlideStageMaxWidth);
      if (typeof host.ResizeObserver === "function") {
        const slideMain = document.querySelector(".slide-main-col");
        if (slideMain) new host.ResizeObserver(syncSlideStageMaxWidth).observe(slideMain);
      }
      workspacePanels.renderModuleOutline("DOC");
      sheetController.updateSheetSelectionAndAggregates("A1");
      slideStudio.bind();
      host.__CONSORSOFFICE_PAGES_UI__ = host.__CONSORSOFFICE_CREATE_PAGES_UI__?.({ document, getDocRuns: () => docRunsUi, systemFonts: desktopBridge.isAvailable() ? desktopBridge.systemFonts : null });
      host.__CONSORSOFFICE_PAGES_UI__?.bind?.();
      host.__CONSORSOFFICE_DOC_RUNS_UI__ = docRunsUi;
      host.__CONSORSOFFICE_BASE_BOARD_HOST__?.init({ document, env: host, invokeIpc, desktopBridge, shellChrome, defer: true, getActiveModule: () => activeModule, getWindowBridge: () => windowBridge, setFeedback: (t) => setStatusFeedback(t), recordUndo: () => ribbonHistory.pushUndoSnapshot(false), captureUndo: () => ribbonHistory.captureWorkspaceSnapshot(false), commitUndo: ribbonHistory.commitDeferredUndoSnapshot, noteActivity: () => { workspaceSession?.noteActivity(); docSharedBuffer?.notifyLocalMutation?.(); } });
      workspacePanels.renderSlideDeck(0);
      activeShortcutModifier = workspaceSession.applyPlatformChrome(
        host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__.guessClientPlatform()
      );
      let launchActivated = false;
      await windowBridge.applyLaunch((mod) => {
        launchActivated = true;
        return ribbonHistory.activatePane(mod);
      });
      isStartScreen = document.getElementById("app")?.dataset.windowKind === "start";
      if (isStartScreen) {
        // The start window has no document: gray the menu items that need one.
        workspaceSession.applyModuleContext(activeModule);
        copilotUi.onModuleChanged();
      } else if (windowBridge.launch.flavor === "pages" && activeModule === "DOC") {
        workspacePanels.saveActiveDocTabState();
        workspaceSession.applyModuleContext("DOC");
        copilotUi.onModuleChanged();
      } else if (!launchActivated) {
        workspaceSession.applyModuleContext(activeModule);
      }
    } finally {
      host.__CONSORSOFFICE_THEME__?.finishBoot?.();
    }
    const recentsPromise = isStartScreen
      ? windowBridge.start().then((entries) => shellChrome.pushRecents(entries)).catch(() => {})
      : null;
    windowBridge.bindStatusTooltips();
    hwpHost.onShortcut((combo) => handleForwardedShortcut(combo)); hwpHost.onCopilotToggle?.(() => copilotUi.toggle());
    hwpHost.onStatus?.((next) => {
      if (next === "ready") {
        void Promise.resolve(windowBridge.listDocumentWindows())
          .then((rows) => (Array.isArray(rows) ? hwpHost.setShellContext({ openWindows: rows.slice(0, 9) }) : false))
          .catch(() => false);
      }
    });
    // The start window has no document of its own: nothing to restore there.
    const recoverId = windowBridge.launch.recover || "";
    const restoredRecord = windowBridge.isStart ? null : await workspaceSession.restoreFromStorage(recoverId).catch(() => null);
    const isHwpHandoff = Boolean(activeModule === "HWP" && restoredRecord?.module === "HWP" && restoredRecord?.hwpState);
    if (!isHwpHandoff) {
      workspaceSession.establishBaseline(restoredRecord);
    }
    if (isHwpHandoff) {
      await hwpHost.whenSettled();
      const applied = await hwpSession.applyRemoteSharedState(restoredRecord.hwpState, {
        dirty: restoredRecord.dirty === true,
        title: restoredRecord.hwpState.fileName,
      }).catch(() => false);
      if (applied) docSharedBuffer?.seedHwpState?.(restoredRecord.hwpState);
      if (recoverId && recoverId !== windowBridge.launch.windowId) {
        await windowBridge.discardRecoveryEntry?.(recoverId);
      }
    } else if (restoredRecord && recoverId && recoverId !== windowBridge.launch.windowId) {
      // A handoff record (새 창 or start-screen recovery) is temporary. A dirty document adopts it under
      // the new window id first; a clean copy needs no record and only has to drop the temporary one.
      const dirtyBefore = workspaceSession.isDirty();
      const adopted = dirtyBefore ? await workspaceSession.flushAutosaveNow({ replaceId: recoverId }) : false;
      if (adopted || !dirtyBefore) await windowBridge.discardRecoveryEntry?.(recoverId);
    }
    if (!windowBridge.isStart && (activeModule === "DOC" || activeModule === "SHEET" || activeModule === "SLIDE" || activeModule === "HWP" || activeModule === "BASE" || activeModule === "BOARD" || activeModule === "PDF") && windowBridge.launch.shared) {
      if (activeModule === "HWP") await hwpHost.whenSettled();
      if (activeModule === "PDF") await pdfEdit.attachClonedSession?.();
      docSharedBuffer?.join?.(windowBridge.launch.shared);
    }
    if (!windowBridge.isStart) host.__CONSORSOFFICE_OFFICE_OPTIONS__?.initBootDefaults?.(restoredRecord);
    workspaceSession.installActivityTracking();
    fileOpen.bindUi();
    hwpSession.bindUi();
    await fileOpen.captureBaselines();
    await loadWorkspaceBootstrap();
    void (recentsPromise || windowBridge.start().then((entries) => shellChrome.pushRecents(entries)).catch(() => {}));
    await windowBridge.loadPending((name, bytes, options) => fileOpen.openDocumentFromBytes(name, bytes, options), () => workspaceSession.markSaved());
    if (!windowBridge.isStart && !isHwpHandoff && !(activeModule === "HWP" && windowBridge.launch.shared)) {
      void (activeModule === "HWP" ? hwpHost.whenSettled() : Promise.resolve()).then(() => hwpSession.restore()).catch(() => {});
    }
    const smokeSteps = { hwp: () => hwpHost.runSmoke(() => ribbonHistory.activatePane("HWP")), pdf: () => hwpSession.smokePdf(), print: () => hwpPrint.smoke(), frame_ipc: () => hwpHost.runFrameProbe() };
    void windowBridge.runSmoke({ invokeIpc, steps: smokeSteps });
  }

  async function loadWorkspaceBootstrap() {
    let boot;
    try {
      boot = await invokeIpc("get_workspace_bootstrap", "");
    } catch (err) {
      workspaceSession.showBootstrapError(err?.message || String(err), () => void loadWorkspaceBootstrap());
      return;
    }
    workspaceSession.hideBootstrapError();
    sheetStoreHelpers.enableSheetSessions(boot?.sheetSessions === true);
    setupRibbonChrome(boot);
  }

  document.addEventListener("DOMContentLoaded", () => {
    void initWorkspace().catch(() => {});
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
