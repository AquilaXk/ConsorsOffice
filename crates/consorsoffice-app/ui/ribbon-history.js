(function (host) {
  "use strict";

  const MAX_DOC_COLUMNS = 3;
  const KO_COLLATOR = new Intl.Collator("ko");

  // Per-page-load client id so the backend keeps ribbon state/undo stacks per browser window.
  function createRibbonSessionId() {
    const cryptoApi = host.crypto || globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
      const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      return "eo-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
    return "eo-" + Date.now().toString(36);
  }

  function cloneSheets(sheets) {
    const fast = host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.cloneSheetStore;
    return typeof fast === "function" ? fast(sheets) : structuredClone(sheets);
  }

  function normalizeRibbonStyleKey(rawStyle) {
    return String(rawStyle || "").toLowerCase().includes("hangul") ? "hangul" : "standard";
  }

  // Next preset after the current one (or the second preset when the current value is not a preset).
  function cyclePreset(presets, current) {
    const curIdx = presets.indexOf(current);
    return presets[curIdx >= 0 ? (curIdx + 1) % presets.length : 1];
  }

  // What a sheet ribbon command may change: the selection (formats, a sum written into the active cell), or the
  // whole sheet for the sort, which takes the data range of its own, and the row count (a row added).
  function ribbonSheetScope(cmdId, sheetController) {
    const full = { r1: 1, c1: 1, r2: Infinity, c2: Infinity };
    return { range: cmdId === "sheet-data-sort" ? full : sheetController.getSelectionRange(), parts: ["sheetRowCounts"] };
  }

  function createRibbonHistory(deps) {
    const {
      document,
      invokeIpc,
      docTabStore,
      sheetDataStore,
      sheetRowCounts,
      slideDeckState,
      localRibbonState,
      ribbonCatalog,
      sheetStoreHelpers,
      extractEditableDocumentText,
      getSheetController,
      getWorkspacePanels,
      getDocRuns,
      getDocLink,
      getDocToc,
      getDocPageSetup,
      getDocTable,
      getDocPages,
      getSlideStudio,
      getActiveModule,
      getHwpHost,
      setActiveModule,
      getActiveSheetName,
      setActiveSheetName,
      getActiveSheetCellRef,
      getActiveSlideIndex,
      getPdfRotationDeg,
      setPdfRotationDeg,
      getPdfEdit,
      enqueueWorkspaceHistoryOp,
      onModuleApplied,
      getWindowBridge,
    } = deps;

    const { syncLocalRibbonStateFromBackend } = ribbonCatalog;

    const ribbonSessionId = createRibbonSessionId();
    const ribbonIpcPayload = (fields) => JSON.stringify({ ...fields, sessionId: ribbonSessionId });
    let workspaceHistory = null;
    let nonBoardZoom = null;
    const sheetHistory = host.__CONSORSOFFICE_CREATE_SHEET_HISTORY__({
      sheetDataStore,
      sheetRowCounts,
      getActiveModule,
      getActiveSheetName,
      getActiveSheetCellRef,
      getController: getSheetController,
      push: (record, meta) => workspaceHistory.pushRecord(record, meta),
      retract: (record) => workspaceHistory.retractRecord(record),
    });
    sheetHistory.runtime = { getController: getSheetController, getActiveModule, getActiveSheetCellRef };

    const getHistoryMutationEpoch = () => workspaceHistory.getEpoch();
    const pushRawUndoSnapshot = (snap, meta) => workspaceHistory.pushRecord(snap, meta);
    const commitDeferredUndoSnapshot = pushRawUndoSnapshot;

    // Document names (opened or saved file names) are part of the undoable workspace state; the
    // window bridge owns them because they also feed the window title.
    function readTabTitles() {
      return getWindowBridge ? getWindowBridge().getTitles() : {};
    }
    function applyTabTitles(titles) {
      if (getWindowBridge) getWindowBridge().applyTitles(titles);
    }

    // `layoutOnly` leaves the cells out: a change that touches no cell (the auto filter's) does not
    // pay for copying them, and its undo keeps the cells as they are then.
    function captureWorkspaceSnapshot(isRibbon = false, layoutOnly = false, { syncDom = true } = {}) {
      const sheetController = getSheetController();
      const workspacePanels = getWorkspacePanels();
      if (syncDom) {
        workspacePanels.saveActiveDocTabState();
        workspacePanels.syncActiveSlideDomStylesToDeck();
      }
      const curSheet = getActiveSheetName();
      if (syncDom) sheetDataStore[curSheet] = sheetController.snapshotDomSheetCells();
      if (!sheetRowCounts[curSheet]) {
        sheetRowCounts[curSheet] = sheetController.getSheetRowCount(curSheet);
      }
      const sheetColumnWidths =
        typeof sheetController.getColumnWidths === "function" ? sheetController.getColumnWidths() : {};
      return {
        isRibbon: Boolean(isRibbon),
        activeModule: getActiveModule(),
        activeSheetName: curSheet,
        activeSheetCellRef: getActiveSheetCellRef(),
        activeSlideIndex: getActiveSlideIndex(),
        pdfRotationDeg: getPdfRotationDeg(),
        pdfStudio: workspacePanels.capturePdfStudioState(),
        viewState: workspacePanels.captureWorkspaceViewState(),
        theme: host.__CONSORSOFFICE_THEME__.getMode(),
        docTabs: structuredClone(docTabStore),
        layoutOnly,
        sheets: layoutOnly ? undefined : cloneSheets(sheetDataStore),
        sheetRowCounts: structuredClone(sheetRowCounts),
        sheetColumnWidths,
        sheetRules: typeof sheetController.getSheetRules === "function" ? sheetController.getSheetRules() : {},
        sheetLayout: host.__CONSORSOFFICE_SHEET_LAYOUT__.getAll(),
        workbookTheme: host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.getTheme() ?? null,
        date1904: host.__CONSORSOFFICE_SHEET_UTILS__?.getDate1904?.() === true,
        defaultFont: host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.get() ?? null,
        calcOptions: host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__?.get() ?? null,
        workbookProps: host.__CONSORSOFFICE_OFFICE_PROPS__?.getSheet() ?? null,
        customTableStyles: host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.getCustomStyles() ?? {}, cellStyles: host.__CONSORSOFFICE_SHEET_CELL_STYLE_LIST__?.payloadField()?.cellStyles ?? [],
        definedNames: host.__CONSORSOFFICE_SHEET_NAMES__.getAll(),
        sheetOrder: host.__CONSORSOFFICE_SHEET_TAB_STRIP__.reconcile(Object.keys(sheetDataStore)),
        slides: structuredClone(slideDeckState),
        ribbonState: structuredClone(localRibbonState),
        tabTitles: readTabTitles(),
        ...(host.__CONSORSOFFICE_BASE_BOARD_HOST__?.captureSnapshotFields?.() || {}),
      };
    }

    function pushUndoSnapshot(isRibbon = false) {
      pushRawUndoSnapshot(captureWorkspaceSnapshot(isRibbon));
    }

    // A snapshot restore says who asked for it: a user action, an undo/redo step, or an internal rollback of a failed
    // attempt. An internal rollback restores the model without emitting user module-change notifications, so a draft
    // under review keeps its 유지/되돌리기 decision.
    const SNAPSHOT_SOURCES = new Set(["user", "undo", "internal-rollback"]);
    function snapshotSourceOf(source) {
      if (!SNAPSHOT_SOURCES.has(source)) throw new Error("unknown snapshot source: " + String(source));
      return source;
    }

    function applyModuleAccent(mod, notifyModuleChange = true, source = "user") {
      setActiveModule(mod);
      localRibbonState.activeModule = mod;
      const shell = document.getElementById("app") || document.querySelector(".app-shell");
      if (shell) shell.dataset.module = mod;

      const hwpNotice = document.getElementById("hwp-manuscript-preview");
      const docEditorEl = document.getElementById("doc-editor");
      if (hwpNotice) {
        hwpNotice.hidden =
          mod !== "HWP" || !docEditorEl?.classList.contains("manuscript-grid");
      }
      if (notifyModuleChange && typeof onModuleApplied === "function") onModuleApplied(mod, source);
    }

    async function activatePaneInternal(mod, skipTabBufferSync, { source = "user" } = {}) {
      snapshotSourceOf(source);
      if (mod === "BASE" || mod === "BOARD") {
        const docPane = document.getElementById("pane-doc");
        const restoreDocPane = Boolean(docPane && !docPane.hidden);
        if (restoreDocPane) docPane.hidden = true;
        try {
          await host.__CONSORSOFFICE_BASE_BOARD_HOST__?.ensureLoaded?.();
        } catch (err) {
          if (restoreDocPane && docPane) docPane.hidden = false;
          throw err;
        }
      }
      const notifyModuleChange = source !== "internal-rollback";
      workspaceHistory.bumpEpoch();
      const sheetController = getSheetController();
      const workspacePanels = getWorkspacePanels();
      const curMod = getActiveModule();
      if (curMod !== mod) {
        host.__CONSORSOFFICE_DOC_MATH_EDIT__?.closeAll?.(document);
        host.__CONSORSOFFICE_DOCKED_PANELS__?.closeAllDocked?.(null, document);
        host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
      }
      if (curMod === "PDF" && mod !== "PDF") getPdfEdit?.()?.reset?.();
      if (curMod === "DOC" && mod !== "DOC") host.__CONSORSOFFICE_DOC_READING_MODE__?.close?.(true);
      if (curMod === "SHEET" && mod !== "SHEET") {
        host.__CONSORSOFFICE_SHEET_WATCH_INSTANCE__?.onLeaveModule?.();
        sheetController.hideDataValidationWidgets?.();
        host.__CONSORSOFFICE_SHEET_PAGE_UI__?.onSheetSwitch?.();
        sheetController?.onLeaveSheetModule?.();
      }
      if (curMod === "BASE" && mod !== "BASE") host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBaseStudio?.()?.leaveModule?.();
      if (curMod === "BOARD" && mod !== "BOARD") host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.()?.leaveModule?.();
      if (!skipTabBufferSync && curMod === "SHEET" && mod !== "SHEET") {
        await sheetController.flushFocusedSheetCellBeforeSwitch();
        sheetController.saveActiveSheetCellsToWorkbook();
      }
      if (curMod === "SLIDE" && mod !== "SLIDE") {
        if (!skipTabBufferSync) workspacePanels.syncActiveSlideDomStylesToDeck();
        host.__CONSORSOFFICE_SLIDE_CANVAS__?.onLeaveModule?.();
      }
      if (!skipTabBufferSync && (curMod === "DOC" || curMod === "HWP") && mod !== curMod) workspacePanels.saveActiveDocTabState();
      applyModuleAccent(mod, notifyModuleChange, source);
      const panes = {
        DOC: document.getElementById("pane-doc"),
        HWP: getHwpHost?.()?.paneForModule() || document.getElementById("pane-doc"),
        SHEET: document.getElementById("pane-sheet"),
        SLIDE: document.getElementById("pane-slide"),
        BASE: document.getElementById("pane-base"),
        BOARD: document.getElementById("pane-board"),
        PDF: document.getElementById("pane-pdf"),
        CONV: document.getElementById("pane-converter"),
      };
      Object.values(panes).forEach((el) => {
        if (el) el.hidden = true;
      });
      const target = panes[mod] || panes.DOC;
      if (target) target.hidden = false;
      if (mod === "SHEET" && curMod !== "SHEET") sheetController.syncDataValidationWidgets?.();

      getWindowBridge?.()?.refresh();
      if (mod === "BOARD") {
        if (curMod !== "BOARD") nonBoardZoom = Number(localRibbonState.zoomPercent || 100);
        const stage = document.querySelector(".canvas-stage");
        if (stage) {
          stage.style.zoom = "";
          delete stage.dataset.zoomFit;
        }
        const slideStage = document.getElementById("slide-stage-box");
        if (slideStage) {
          slideStage.style.zoom = "";
          slideStage.style.removeProperty("--slide-scale");
          slideStage.style.transform = "";
          delete slideStage.dataset.zoomFit;
        }
        const bZoom = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.()?.getState?.().viewport?.zoom ?? 100;
        host.__CONSORSOFFICE_ZOOM__?.syncExternal?.(bZoom);
      } else if (curMod === "BOARD") {
        const restoreZoom = skipTabBufferSync ? Number(localRibbonState.zoomPercent || 100) : (nonBoardZoom ?? 100);
        nonBoardZoom = null;
        if (host.__CONSORSOFFICE_ZOOM__?.apply) {
          host.__CONSORSOFFICE_ZOOM__.apply(restoreZoom);
        } else {
          const stage = document.querySelector(".canvas-stage");
          if (stage) stage.style.zoom = restoreZoom + "%";
        }
      } else {
        host.__CONSORSOFFICE_ZOOM_RANGE__?.syncSlider?.(document.getElementById("status-zoom-slider"), mod);
      }
      if (!skipTabBufferSync && (mod === "DOC" || mod === "HWP") && mod !== curMod) {
        workspacePanels.restoreDocTabState(mod);
        if (notifyModuleChange && typeof onModuleApplied === "function") onModuleApplied(mod, source);
      }
      const splitStage = document.querySelector(".canvas-stage");
      if (splitStage?.dataset?.splitView === "true") workspacePanels.syncSplitComparePane(splitStage);
      workspacePanels.renderModuleOutline(mod);
      getSheetController()?.syncSheetFormatToolbar?.();
      getSheetController()?.syncChartLayer?.();
      host.__CONSORSOFFICE_SHEET_PIVOT__?.syncBar?.();
      host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
      void getHwpHost?.()?.onModuleActivated(mod);
    }

    function activatePane(mod, skipTabBufferSync) {
      return enqueueWorkspaceHistoryOp(() => activatePaneInternal(mod, skipTabBufferSync));
    }

    function applyPdfRotationDom(nextRot) {
      setPdfRotationDeg(nextRot);
      const badge = document.getElementById("pdf-rotation-badge");
      const card = document.getElementById("pdf-page-card");
      if (badge) badge.textContent = "회전: " + nextRot + "°";
      if (card) {
        card.style.transform = "rotate(" + nextRot + "deg)";
        card.dataset.rotatedQuarter = nextRot % 180 !== 0 ? "true" : "false";
      }
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
    }

    // Draws the tabs again: sheets that are gone lose theirs, new ones get one, hidden ones none.
    function syncSheetTabBar(activeSheetName) {
      host.__CONSORSOFFICE_SHEET_TAB_STRIP__.render({ document, keys: Object.keys(sheetDataStore), active: activeSheetName });
    }

    // `keepProtections`: an undo or a redo (a step recorded before cannot lift a protection); a restore of the
    // autosave or of an opened file applies the protection the snapshot has.
    function restoreSnapshotStores(snap, sheetController, keepProtections, adopt, options = {}) {
      const currentSheets = Object.keys(sheetDataStore);
      if (snap.docTabs) {
        const reviewPane = host.__CONSORSOFFICE_DOC_REVIEW_PANE__;
        const curDocProt = keepProtections ? reviewPane?.readActiveDocProtection?.(document, docTabStore, getActiveModule()) : undefined;
        const lockDocContent = Boolean(keepProtections && curDocProt?.enforcement && (curDocProt.edit === "readOnly" || curDocProt.edit === "comments" || curDocProt.edit === "forms"));
        if (!lockDocContent || !docTabStore.DOC) {
          docTabStore.DOC = snap.docTabs.DOC ? structuredClone(snap.docTabs.DOC) : null;
        }
        if (keepProtections && docTabStore.DOC && curDocProt !== undefined) {
          reviewPane?.applyProtectionToDocTab?.(docTabStore.DOC, curDocProt);
        }
        docTabStore.HWP = snap.docTabs.HWP ? structuredClone(snap.docTabs.HWP) : null;
      }
      if (snap.sheets) {
        const clonedRowCounts = snap.sheetRowCounts ? structuredClone(snap.sheetRowCounts) : null;
        sheetController.replaceLiveSheetDataStore(adopt ? snap.sheets : cloneSheets(snap.sheets), clonedRowCounts);
        if (snap.scope !== "sheet") host.__CONSORSOFFICE_SHEET_WATCH_INSTANCE__?.syncSheets?.();
      }
      if (snap.sheetColumnWidths && typeof sheetController.replaceColumnWidths === "function") {
        sheetController.replaceColumnWidths(structuredClone(snap.sheetColumnWidths));
      }
      if (snap.sheetRules) host.__CONSORSOFFICE_SHEET_RULES__.replaceAll(structuredClone(snap.sheetRules), true);
      if (snap.sheetLayout) {
        const layout = keepProtections ? host.__CONSORSOFFICE_SHEET_PROTECT__.keepProtection(snap, currentSheets) : snap.sheetLayout;
        host.__CONSORSOFFICE_SHEET_LAYOUT__.replaceAll(layout);
      }
      if ("workbookTheme" in snap) {
        host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.setTheme(snap.workbookTheme ?? null);
        host.__CONSORSOFFICE_SHEET_CHART_UI__?.syncLayer?.();
      }
      if ("date1904" in snap) host.__CONSORSOFFICE_SHEET_UTILS__?.setDate1904?.(snap.date1904);
      if ("defaultFont" in snap) host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.restore(snap.defaultFont, document);
      else if (snap.scope !== "sheet") host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.restore(null, document);
      if ("calcOptions" in snap) host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__?.restore(snap.calcOptions, document);
      if ("workbookProps" in snap) host.__CONSORSOFFICE_OFFICE_PROPS__?.restoreSheet(snap.workbookProps);
      if ("customTableStyles" in snap) host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.setCustomStyles(snap.customTableStyles || {});
      if ("cellStyles" in snap) host.__CONSORSOFFICE_SHEET_CELL_STYLE_LIST__?.hydrate({ cellStyles: snap.cellStyles });
      if (snap.definedNames) host.__CONSORSOFFICE_SHEET_NAMES__.replaceAll(structuredClone(snap.definedNames), true);
      if (Array.isArray(snap.sheetOrder)) host.__CONSORSOFFICE_SHEET_TAB_STRIP__.replaceOrder(snap.sheetOrder);
      if (Array.isArray(snap.slides)) {
        slideDeckState.splice(0, slideDeckState.length, ...structuredClone(snap.slides));
      }
      host.__CONSORSOFFICE_BASE_BOARD_HOST__?.restoreSnapshotFields?.(snap, {
        preserveBaseView: options?.preserveBaseView === true,
        preserveBoardViewport: options?.preserveBoardViewport === true,
      });
    }

    // The pdf, view, theme and document-name parts of a whole snapshot.
    function restoreWorkspaceWideState(snap) {
      const workspacePanels = getWorkspacePanels();
      applyPdfRotationDom(typeof snap.pdfRotationDeg === "number" ? snap.pdfRotationDeg : 0);
      workspacePanels.restorePdfStudioState(snap.pdfStudio);
      workspacePanels.restoreWorkspaceViewState(snap.viewState, snap.activeModule || getActiveModule());
      if (snap.theme) host.__CONSORSOFFICE_THEME__.setMode(snap.theme);
      localRibbonState.darkThemeEnabled = host.__CONSORSOFFICE_THEME__.getEffective() === "dark";
      applyTabTitles(snap.tabTitles);
    }

    // `adopt`: the snapshot's per-sheet maps become the model's own (the caller built them and keeps no copy).
    async function restoreWorkspaceSnapshot(snap, backendSyncRes, { keepProtections = false, adopt = false, source = "user" } = {}) {
      snapshotSourceOf(source);
      if (!snap) return;
      host.__CONSORSOFFICE_DOC_READING_MODE__?.close?.(true);
      getSlideStudio?.()?.endShow?.();
      const sheetController = getSheetController();
      const workspacePanels = getWorkspacePanels();
      sheetController.bumpSnapshotEpoch();
      restoreSnapshotStores(snap, sheetController, keepProtections, adopt, { preserveBaseView: source === "undo", preserveBoardViewport: source === "undo" });
      if (snap.ribbonState) {
        Object.assign(localRibbonState, structuredClone(snap.ribbonState));
      }
      if (backendSyncRes) {
        syncLocalRibbonStateFromBackend(localRibbonState, backendSyncRes);
      }
      // A sheet step carries the sheet's own state only (`sheet-history.js`); the rest of the workspace stays as it is.
      const wholeWorkspace = snap.scope !== "sheet";
      if (wholeWorkspace) restoreWorkspaceWideState(snap);
      const targetMod = snap.activeModule || getActiveModule();
      if (wholeWorkspace) {
        if (targetMod === "DOC" || targetMod === "HWP") {
          workspacePanels.restoreDocTabState(targetMod);
        } else if (docTabStore.DOC) {
          workspacePanels.restoreDocTabState("DOC");
        }
      }
      if (snap.activeSheetName) {
        setActiveSheetName(snap.activeSheetName);
        syncSheetTabBar(snap.activeSheetName);
        sheetController.restoreDomSheetCells(snap.activeSheetName, { keepExtent: !wholeWorkspace });
        sheetController.updateSheetSelectionAndAggregates(snap.activeSheetCellRef || "A1");
        // The rules are evaluated on the restored cells, not on the page's cells of before.
        if (snap.sheetRules) host.__CONSORSOFFICE_SHEET_RULES__.notify();
      }
      if (typeof snap.activeSlideIndex === "number" && slideDeckState.length > 0) {
        workspacePanels.renderSlideDeck(Math.min(snap.activeSlideIndex, slideDeckState.length - 1));
      }
      await activatePaneInternal(targetMod, true, { source });
      sheetController.refreshFocusedSheetCellPendingSnapshot();
    }

    workspaceHistory = host.__CONSORSOFFICE_CREATE_WORKSPACE_HISTORY__({
      document,
      invokeIpc,
      docTabStore,
      sheetDataStore,
      sheetStoreHelpers,
      ribbonIpcPayload,
      sheetHistory,
      getSheetController,
      getActiveSheetName,
      captureWorkspaceSnapshot,
      restoreWorkspaceSnapshot,
      activatePane: (mod) => activatePaneInternal(mod, true),
      enqueueWorkspaceHistoryOp,
    });

    const { prepareRibbonAsyncEffect, viewRibbonEffectFor, applyDocumentPaneEffect } = host.__CONSORSOFFICE_CREATE_RIBBON_DOC_EFFECTS__({
      document, localRibbonState, invokeIpc, extractEditableDocumentText,
      getSheetController, getWorkspacePanels, getDocRuns, getDocToc,
      getDocPageSetup, getDocTable, getActiveModule,
    });

    function setSheetSummary(execRes) {
      const out = document.getElementById("sheet-eval-result");
      if (out && execRes?.summary) out.textContent = execRes.summary;
    }

    function applySheetRibbonEffect(cmdId, execRes, preparedEffect) {
      const sheetController = getSheetController();
      // Cell formatting (bold/italic/underline/strike/size) applies to the whole selected range.
      if (sheetController.applySheetFormatCommand(cmdId)) return;
      switch (cmdId) {
        case "sheet-data-autosum":
          sheetController.commitPreparedFormulaBarEvaluation(preparedEffect?.formulaPrep, null);
          break;
        case "sheet-data-fn-browser":
          sheetController.commitPreparedFormulaBarEvaluation(preparedEffect?.formulaPrep, null);
          host.__CONSORSOFFICE_SHEET_FN_DIALOG__?.open?.();
          break;
        case "sheet-data-sort":
          void sheetController.sortActiveSheetRange();
          setSheetSummary(execRes);
          break;
        case "sheet-insert-table":
          void sheetController.runSheetStructure("table-create");
          break;
        case "sheet-mod-pivot":
          sheetController.openPivotDialog();
          break;
        case "sheet-mod-chart":
        case "sheet-insert-chart":
          sheetController.applySheetChartSummary(execRes);
          sheetController.openChartDialog?.();
          break;
        case "sheet-mod-condfmt":
          sheetController.openConditionalFormatDialog();
          break;
        case "sheet-insert-link":
          sheetController.openHyperlinkDialog();
          break;
        case "sheet-mod-freeze":
          void sheetController.runSheetStructure("freeze-selection");
          break;
        case "sheet-review-comment":
          void sheetController.runSheetStructure("note-insert");
          break;
        default:
          setSheetSummary(execRes);
      }
    }

    const SLIDE_TITLE_TOGGLES = {
      "slide-home-bold": ["fontWeight", "700"],
      "slide-home-italic": ["fontStyle", "italic"],
      "slide-home-underline": ["textDecoration", "underline"],
    };
    const SLIDE_TITLE_SIZES = ["20px", "22px", "24px", "18px"];
    const SLIDE_TITLE_COLORS = ["", "var(--accent-strong)", "var(--accent-light)", ""];
    const SLIDE_PADDINGS = ["20px", "12px", "28px"];
    const SLIDE_TRANSITIONS = ["none", "fade", "push", "zoom"];

    function slideTitleEffect(cmdId, ctx) {
      if (host.__CONSORSOFFICE_SLIDE_CANVAS__?.applyFormatting?.(cmdId)) return true;
      const { titleZone } = ctx;
      if (!titleZone) return false;
      const toggle = SLIDE_TITLE_TOGGLES[cmdId];
      if (toggle) {
        const [prop, value] = toggle;
        titleZone.style[prop] = titleZone.style[prop] !== value ? value : "";
      } else if (cmdId === "slide-home-style") {
        const presetIdx = SLIDE_TITLE_SIZES.indexOf(cyclePreset(SLIDE_TITLE_SIZES, titleZone.style.fontSize));
        titleZone.style.fontSize = SLIDE_TITLE_SIZES[presetIdx];
        titleZone.style.color = SLIDE_TITLE_COLORS[presetIdx];
      } else {
        return false;
      }
      getWorkspacePanels().syncActiveSlideDomStylesToDeck();
      return true;
    }

    function slideSortLower(execRes, ctx) {
      const { curSlide, curIdx } = ctx;
      const asc = Boolean(execRes?.sortAscending);
      const parts = curSlide.lower
        .split("·")
        .map((s) => s.trim())
        .filter(Boolean);
      parts.sort((a, b) => (asc ? KO_COLLATOR.compare(a, b) : KO_COLLATOR.compare(b, a)));
      curSlide.lower = parts.join(" · ");
      getWorkspacePanels().renderSlideDeck(curIdx);
    }

    function slidePresenterMode(ctx) {
      const { stageBox } = ctx;
      if (stageBox) {
        stageBox.dataset.presenterMode = stageBox.dataset.presenterMode !== "true" ? "true" : "false";
        getWorkspacePanels().syncActiveSlideDomStylesToDeck();
      }
      if (document.getElementById("slide-laser-dot")?.hidden) document.getElementById("btn-slide-laser")?.click();
      host.__CONSORSOFFICE_SLIDE_CANVAS__?.startPresenterShow?.();
    }

    function slideCycleTransition(ctx) {
      const sel = document.getElementById("slide-transition-select");
      const { curSlide, curIdx } = ctx;
      if (!sel || !curSlide) return;
      const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
      const ext = host.__CONSORSOFFICE_SLIDE_EXT__;
      const current = (codec?.normalizeTransition ? codec.normalizeTransition(curSlide.transition) : sel.value) || "none";
      const next = SLIDE_TRANSITIONS[(SLIDE_TRANSITIONS.indexOf(current) + 1) % SLIDE_TRANSITIONS.length];
      sel.value = next;
      curSlide.transition = next;
      const dir = ext?.transitionDirFor ? ext.transitionDirFor(next, curSlide.transitionDir) : undefined;
      if (dir) curSlide.transitionDir = dir;
      else delete curSlide.transitionDir;
      getWorkspacePanels().renderSlideDeck(curIdx);
    }

    const SLIDE_CONTENT_HANDLERS = {
      "slide-data-sort": (_cmdId, execRes, ctx) => {
        if (!ctx.curSlide?.lower) return false;
        slideSortLower(execRes, ctx);
        return true;
      },
      "slide-mod-presenter": (_cmdId, _execRes, ctx) => {
        slidePresenterMode(ctx);
        return true;
      },
      "slide-mod-transition": (_cmdId, _execRes, ctx) => {
        slideCycleTransition(ctx);
        return true;
      },
    };

    function slideContentEffect(cmdId, execRes, ctx) {
      const handler = SLIDE_CONTENT_HANDLERS[cmdId];
      return typeof handler === "function" ? handler(cmdId, execRes, ctx) : false;
    }

    const SLIDE_STAGE_HANDLERS = {
      "slide-layout-paper": () => getSlideStudio?.()?.cycleDeckAspect?.({ recordUndo: false }),
      "slide-layout-orientation": () => getSlideStudio?.()?.toggleDeckOrientation?.({ recordUndo: false }),
      "slide-layout-columns": ({ stageBox, lowerZone }, cmdId, execRes) => {
        if (!lowerZone) {
          stageBox.dataset.layoutState = execRes?.summary || cmdId;
          return;
        }
        const curCols = Number(lowerZone.style.columnCount || "1");
        const cols = curCols >= MAX_DOC_COLUMNS ? 1 : curCols + 1;
        lowerZone.style.columnCount = cols > 1 ? String(cols) : "";
      },
      "slide-layout-margins": ({ stageBox }) => {
        stageBox.style.padding = cyclePreset(SLIDE_PADDINGS, stageBox.style.padding);
      },
      "slide-mod-master": () => host.__CONSORSOFFICE_SLIDE_CANVAS__?.dialogs?.openForRibbonCommand?.("slide-mod-master"),
      "slide-mod-snap": () => host.__CONSORSOFFICE_SLIDE_CANVAS__?.toggleSnap?.(),
    };

    const UNSUPPORTED_SLIDE_STAGE_CMDS = new Set(["slide-data-validation", "slide-review-track"]);

    function slideStageEffect(cmdId, execRes, ctx) {
      if (UNSUPPORTED_SLIDE_STAGE_CMDS.has(cmdId)) return;
      const handler = SLIDE_STAGE_HANDLERS[cmdId];
      if (typeof handler === "function") handler(ctx, cmdId, execRes);
      else ctx.stageBox.dataset.layoutState = execRes?.summary || cmdId;
      getWorkspacePanels().syncActiveSlideDomStylesToDeck();
    }

    function applySlideRibbonEffect(cmdId, execRes) {
      const curIdx = getActiveSlideIndex();
      const ctx = {
        lowerZone: document.getElementById("slide-lower-zone"),
        stageBox: document.getElementById("slide-stage-box"),
        titleZone: document.getElementById("slide-title-zone"),
        curIdx,
        curSlide: slideDeckState[curIdx],
      };
      const handled = slideTitleEffect(cmdId, ctx) || slideContentEffect(cmdId, execRes, ctx);
      if (!handled && ctx.stageBox) slideStageEffect(cmdId, execRes, ctx);
      const metaStatus = document.getElementById("slide-meta-status");
      if (metaStatus && execRes?.summary && cmdId !== "slide-mod-transition" && cmdId !== "slide-mod-master") {
        metaStatus.textContent =
          "슬라이드 " + (getActiveSlideIndex() + 1) + " / " + slideDeckState.length + " · " + execRes.summary;
      }
    }

    const PDF_BADGE_EFFECTS = {
      "pdf-mod-splitmerge": { cls: "pdf-splitmerge-badge", dataKey: "pdfSplitmerge", fallback: "페이지 분할·병합 준비 완료" },
    };

    function applyPdfBadge(spec, execRes) {
      const card = document.getElementById("pdf-page-card");
      if (!card) return;
      const existing = card.querySelector("." + spec.cls);
      const badge = existing || document.createElement("span");
      badge.className = spec.cls;
      badge.dataset[spec.dataKey] = "true";
      badge.textContent = execRes?.summary || spec.fallback;
      if (!existing) card.appendChild(badge);
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
    }

    async function applyRibbonDomSideEffects(cmdId, execRes, preparedEffect, options = {}) {
      const viewEffect = viewRibbonEffectFor(cmdId);
      if (viewEffect) {
        viewEffect(cmdId, execRes, preparedEffect, options);
        return;
      }
      if (applyDocumentPaneEffect(cmdId, execRes, options)) return;
      if (cmdId.startsWith("sheet-")) {
        applySheetRibbonEffect(cmdId, execRes, preparedEffect);
        return;
      }
      if (cmdId.startsWith("slide-")) {
        applySlideRibbonEffect(cmdId, execRes);
        return;
      }
      if (cmdId === "pdf-mod-rotate") {
        const rotated = typeof execRes?.pdfRotationDegrees === "number" ? execRes.pdfRotationDegrees : (getPdfRotationDeg() + 90) % 360;
        applyPdfRotationDom(rotated);
        getWorkspacePanels().applyPdfStudioFormState();
        return;
      }
      if (cmdId === "pdf-mod-tooffice") {
        await activatePaneInternal("CONV", false);
        return;
      }
      if (cmdId === "pdf-mod-highlight") getWorkspacePanels().applyPdfHighlight(options.highlight);
      if (cmdId === "pdf-mod-splitmerge" && getPdfEdit?.()?.isActive()) {
        // On the opened file the shell asks and does it; the badge tells what happened.
        applyPdfBadge(PDF_BADGE_EFFECTS[cmdId], { summary: await getPdfEdit().splitMerge() });
        return;
      }
      if (PDF_BADGE_EFFECTS[cmdId]) applyPdfBadge(PDF_BADGE_EFFECTS[cmdId], execRes);
      if (cmdId.startsWith("pdf-")) getWorkspacePanels().applyPdfStudioFormState();
    }

    // HWP ribbon commands edit the text-only fallback editor; the embedded editor has its own toolbar.
    function isHwpEmbedCommandBlocked(cmdId, mod) {
      const hwpHost = getHwpHost?.();
      if (mod !== "HWP" || !hwpHost?.isEmbedActive() || cmdId.endsWith("-view-theme")) return false;
      return true;
    }

    // 대화상자를 여는 명령은 상태 줄을 바꾸지 않는다.
    const SHEET_PAGE_COMMANDS = new Set(["sheet-layout-paper", "sheet-layout-orientation", "sheet-layout-margins"]);
    const DIALOG_COMMANDS = new Set(["sheet-insert-table", "sheet-mod-pivot", "sheet-mod-condfmt", "sheet-insert-link", "sheet-mod-freeze", "sheet-review-comment", "sheet-data-fn-browser", "pdf-mod-highlight", "doc-mod-toc", "document-review-comment", "slide-mod-master"]);
    // These commands only open a dialog; the dialog's confirmation records its own step. Asking the engine for the
    // command here would push a backend step with no matching workspace step and shift the engine stack out of sync.
    const DIALOG_ONLY_COMMANDS = new Set(["sheet-insert-table", "sheet-review-comment", "slide-mod-master"]);

    function isDocRestrictedRibbonBlocked(cmdId, mod) {
      if (mod !== "DOC") return false;
      if (!cmdId.startsWith("document-") && !cmdId.startsWith("doc-mod-")) return false;
      if (cmdId === "document-review-comment") return false;
      if (cmdId.includes("-view-") || cmdId.endsWith("-review-verify") || cmdId.endsWith("-review-stats") || cmdId.endsWith("-manuscript")) return false;
      const review = host.__CONSORSOFFICE_DOC_REVIEW_PANE__;
      const ed = document.getElementById("doc-editor");
      if (cmdId === "document-review-track" && review?.isTrackChangesLocked?.(ed) && ed?.dataset?.eoTrackChanges === "true") {
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "편집 제한이 적용된 문서입니다";
        return true;
      }
      return Boolean(review?.guardEditing?.(document, ed));
    }

    function executeTrackedRibbonCommand(cmdId, options = {}) {
      if (isDocRestrictedRibbonBlocked(cmdId, options.targetModule || getActiveModule())) {
        return Promise.resolve(null);
      }
      // The highlight command asks for its phrase, kind and color first; the dialog's 확인 runs it again with them.
      if (cmdId === "pdf-mod-highlight" && !options.highlight) {
        getWorkspacePanels().openPdfHighlightDialog();
        return Promise.resolve(null);
      }
      // The table of contents asks for its levels first and the dialog's 확인 runs the command with them; the update asks for its scope first.
      if (cmdId === "doc-mod-toc" && !options.toc) return Promise.resolve(getDocToc().open());
      if (cmdId === "doc-mod-toc-update") return Promise.resolve(getDocToc().openUpdate ? getDocToc().openUpdate() : getDocToc().update());
      // The Hangul window's edit-paper item is the embedded editor's own command (`page:setup`, F7).
      if (cmdId === "hwp-layout-paper" && getHwpHost?.()?.isEmbedActive()) {
        return Promise.resolve(getHwpHost().call("automation.execute", { id: "page:setup", allowDialog: true }).catch(() => {}));
      }
      // The sheet's paper, orientation and margin commands are the page setup dialog (`sheet-page.js`).
      if (SHEET_PAGE_COMMANDS.has(cmdId)) return Promise.resolve(getSheetController().runSheetStructure("page-setup"));
      // The page break splits the block at the caret in the page, like Ctrl+Enter in the editor.
      if (cmdId === "doc-mod-page-break") return Promise.resolve(getDocPages().insertPageBreak());
      // Dialog-based commands open cleanly without recording an empty undo step or stub nodes.
      if (cmdId === "document-insert-link" || cmdId === "hwp-insert-link" || cmdId === "slide-insert-link") {
        getDocLink().open();
        return Promise.resolve(null);
      }
      if (cmdId === "document-review-comment" || cmdId === "hwp-review-comment" || cmdId === "slide-review-comment") {
        host.__CONSORSOFFICE_DOC_NOTES_API__?.openNewCommentDialog?.();
        return Promise.resolve(null);
      }
      if (cmdId === "doc-mod-mailmerge" && !options.mailMergeValues) {
        getWorkspacePanels().openDocMailMergeDialog((values, runOptions) =>
          executeTrackedRibbonCommand("doc-mod-mailmerge", { ...options, mailMergeValues: values, mailMergeRunOptions: runOptions })
        );
        return Promise.resolve(null);
      }
      if (cmdId === "document-insert-shape" || cmdId === "hwp-insert-shape") {
        getWorkspacePanels().openDocShapeDialog();
        return Promise.resolve(null);
      }
      if (cmdId === "sheet-insert-shape") { host.__CONSORSOFFICE_SHEET_SHAPES__?.openShapeDialog(null, "rect"); return Promise.resolve(null); }
      if (cmdId === "document-insert-chart" || cmdId === "hwp-insert-chart") {
        getWorkspacePanels().openDocChartDialog();
        return Promise.resolve(null);
      }
      if (cmdId === "document-data-fn-browser" || cmdId === "hwp-data-fn-browser") {
        getWorkspacePanels().openDocFnDialog();
        return Promise.resolve(null);
      }
      if (cmdId === "slide-insert-table" || cmdId === "slide-insert-chart" || cmdId === "slide-insert-shape") {
        host.__CONSORSOFFICE_SLIDE_CANVAS__?.dialogs?.openForRibbonCommand?.(cmdId);
        return Promise.resolve(null);
      }
      if (cmdId.endsWith("-review-verify") && !options.skipSecurityDialog && !isHwpEmbedCommandBlocked(cmdId, options.targetModule || getActiveModule())) {
        getWorkspacePanels().openToolDialog("security-dialog");
      }
      return enqueueWorkspaceHistoryOp(async () => {
        const sheetController = getSheetController();
        await sheetController.commitPendingFocusedSheetCell(true);
        const effectiveModule = options.targetModule || getActiveModule();
        // A sheet command changes cells of the sheet only: its step keeps those, not the workspace.
        const sheetStep = effectiveModule === "SHEET" && cmdId.startsWith("sheet-");
        const preSnapshot = sheetStep ? sheetHistory.begin(ribbonSheetScope(cmdId, sheetController)) : captureWorkspaceSnapshot(true);
        if (isHwpEmbedCommandBlocked(cmdId, effectiveModule)) return null;
        const preparedEffect = await prepareRibbonAsyncEffect(cmdId, effectiveModule);
        const currentStyle = normalizeRibbonStyleKey(localRibbonState.ribbonStyle);
        const execRes = DIALOG_ONLY_COMMANDS.has(cmdId)
          ? null
          : await invokeIpc("execute_ribbon_command", ribbonIpcPayload({ commandId: cmdId }));
        const ribbonModule = execRes?.activeModule || effectiveModule;
        if (!sheetStep) preSnapshot.ribbonModule = ribbonModule;
        syncLocalRibbonStateFromBackend(localRibbonState, execRes);
        localRibbonState.ribbonStyle = currentStyle;
        localRibbonState.darkThemeEnabled = host.__CONSORSOFFICE_THEME__.getEffective() === "dark";
        if (options.targetModule && options.targetModule !== getActiveModule()) {
          await activatePaneInternal(options.targetModule, false);
        } else {
          localRibbonState.activeModule = getActiveModule();
        }
        await applyRibbonDomSideEffects(cmdId, execRes, preparedEffect, options);
        // The sort runs on after the command returns: the step keeps the cells as they were, changed or not.
        // The 표 만들기 and 새 메모 dialogs make their own step when confirmed: opening them records none.
        if (cmdId === "sheet-insert-table" || cmdId === "document-review-comment" || cmdId === "sheet-review-comment" || cmdId === "slide-mod-master") {
          // nothing to keep
        } else if (sheetStep) sheetHistory.commit(preSnapshot, { compact: false, ribbonModule });
        else commitDeferredUndoSnapshot(preSnapshot);
        sheetController.refreshFocusedSheetCellPendingSnapshot();
        const fb = document.getElementById("status-command-feedback");
        if (fb && execRes && !options.skipFeedback && !DIALOG_COMMANDS.has(cmdId)) {
          const fallbackMsg = options.fallbackTitle ? "명령 실행: " + options.fallbackTitle : "";
          fb.textContent = execRes.summary || fallbackMsg;
        }
        return execRes;
      });
    }

    // 형광펜·밑줄 주석 대화상자: 확인은 입력을 명령에 실어 실행하고(실행 취소 한 단계), 빈 문구는 주석을 지웁니다.
    function bindPdfHighlightDialog() {
      const bindDialog = () => {
        const dialog = document.getElementById("pdf-highlight-dialog");
        const apply = () => {
          const value = (id) => document.getElementById(id)?.value ?? "";
          const highlight = {
            text: value("pdf-highlight-text").trim(),
            kind: value("pdf-highlight-kind-select"),
            color: value("pdf-highlight-color-select"),
          };
          dialog?.close?.();
          void executeTrackedRibbonCommand("pdf-mod-highlight", { highlight }).catch(() => {});
        };
        document.getElementById("btn-pdf-highlight-apply")?.addEventListener("click", apply);
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("pdf-highlight-dialog", bindDialog, document);
      else bindDialog();
    }

    function captureSheetSharedState({ syncDom = true } = {}) {
      const sheetController = getSheetController();
      const curSheet = getActiveSheetName();
      if (syncDom && getActiveModule() === "SHEET") {
        sheetDataStore[curSheet] = sheetController.snapshotDomSheetCells();
      }
      if (!sheetRowCounts[curSheet]) {
        sheetRowCounts[curSheet] = sheetController.getSheetRowCount(curSheet);
      }
      return {
        sheets: cloneSheets(sheetDataStore),
        sheetRowCounts: structuredClone(sheetRowCounts),
        sheetColumnWidths:
          typeof sheetController.getColumnWidths === "function" ? sheetController.getColumnWidths() : {},
        sheetRules: typeof sheetController.getSheetRules === "function" ? sheetController.getSheetRules() : {},
        sheetLayout: host.__CONSORSOFFICE_SHEET_LAYOUT__.getAll(),
        workbookTheme: host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.getTheme() ?? null,
        date1904: host.__CONSORSOFFICE_SHEET_UTILS__?.getDate1904?.() === true,
        defaultFont: host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.get() ?? null,
        calcOptions: host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__?.get() ?? null,
        workbookProps: host.__CONSORSOFFICE_OFFICE_PROPS__?.getSheet() ?? null,
        customTableStyles: host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.getCustomStyles() ?? {},
        cellStyles: host.__CONSORSOFFICE_SHEET_CELL_STYLE_LIST__?.payloadField()?.cellStyles ?? [],
        definedNames: host.__CONSORSOFFICE_SHEET_NAMES__.getAll(),
        sheetOrder: host.__CONSORSOFFICE_SHEET_TAB_STRIP__.reconcile(Object.keys(sheetDataStore)),
      };
    }

    function applyRemoteSheetState(sheetState) {
      if (!sheetState || typeof sheetState !== "object" || !sheetState.sheets) return false;
      const sheetController = getSheetController();
      const workspacePanels = getWorkspacePanels();
      const vp = document.getElementById("sheet-viewport");
      const prevScrollTop = vp ? Number(vp.scrollTop || 0) : 0;
      const prevScrollLeft = vp ? Number(vp.scrollLeft || 0) : 0;
      const prevSheet = getActiveSheetName();
      const prevRef = getActiveSheetCellRef() || "A1";
      const prevOrder = host.__CONSORSOFFICE_SHEET_TAB_STRIP__.reconcile(Object.keys(sheetDataStore));
      const nextOrder = Array.isArray(sheetState.sheetOrder) && sheetState.sheetOrder.length > 0
        ? sheetState.sheetOrder.filter((name) => Object.hasOwn(sheetState.sheets, name))
        : Object.keys(sheetState.sheets);
      let targetSheet = prevSheet;
      if (!Object.hasOwn(sheetState.sheets, targetSheet)) {
        const oldIdx = prevOrder.indexOf(prevSheet);
        if (oldIdx >= 0 && prevOrder.length === nextOrder.length && nextOrder[oldIdx] && !prevOrder.includes(nextOrder[oldIdx])) {
          targetSheet = nextOrder[oldIdx];
        } else {
          targetSheet = nextOrder[0] || Object.keys(sheetState.sheets)[0] || "Sheet1";
        }
      }
      sheetController.bumpSnapshotEpoch();
      restoreSnapshotStores({ ...sheetState, scope: "sheet" }, sheetController, false, false);
      setActiveSheetName(targetSheet);
      syncSheetTabBar(targetSheet);
      sheetController.restoreDomSheetCells(targetSheet);
      sheetController.updateSheetSelectionAndAggregates(prevRef);
      if (sheetState.sheetRules) host.__CONSORSOFFICE_SHEET_RULES__.notify();
      sheetController.syncSheetFormatToolbar?.();
      sheetController.syncChartLayer?.();
      host.__CONSORSOFFICE_SHEET_PIVOT__?.syncBar?.();
      sheetController.refreshFocusedSheetCellPendingSnapshot?.();
      const stage = document.querySelector(".canvas-stage");
      if (stage?.dataset?.splitView === "true") workspacePanels.syncSplitComparePane(stage);
      workspacePanels.renderModuleOutline("SHEET");
      if (vp) {
        vp.scrollTop = prevScrollTop;
        vp.scrollLeft = prevScrollLeft;
      }
      return true;
    }

    function buildSheetOnlySnapshot(sheetState) {
      const snap = captureWorkspaceSnapshot(false, true, { syncDom: false });
      snap.activeModule = "SHEET";
      snap.layoutOnly = false;
      snap.activeSheetName = getActiveSheetName();
      snap.activeSheetCellRef = getActiveSheetCellRef();
      Object.assign(snap, {
        sheets: cloneSheets(sheetState.sheets),
        sheetRowCounts: structuredClone(sheetState.sheetRowCounts || {}),
        sheetColumnWidths: structuredClone(sheetState.sheetColumnWidths || {}),
        sheetRules: structuredClone(sheetState.sheetRules || {}),
        sheetLayout: structuredClone(sheetState.sheetLayout || {}),
        workbookTheme: sheetState.workbookTheme ?? null,
        date1904: sheetState.date1904 === true,
        defaultFont: structuredClone(sheetState.defaultFont ?? null),
        calcOptions: structuredClone(sheetState.calcOptions ?? null),
        workbookProps: structuredClone(sheetState.workbookProps ?? null),
        customTableStyles: structuredClone(sheetState.customTableStyles || {}),
        cellStyles: structuredClone(sheetState.cellStyles || []),
        definedNames: structuredClone(sheetState.definedNames || {}),
        sheetOrder: Array.isArray(sheetState.sheetOrder) ? sheetState.sheetOrder.slice() : Object.keys(sheetState.sheets),
      });
      return snap;
    }

    function pushRemoteSheetUndo(sheetState) {
      if (!sheetState?.sheets) return false;
      return workspaceHistory.pushRemoteRecord(buildSheetOnlySnapshot(sheetState));
    }

    function applyRemoteSheetHistoryStep(direction, preSheetState) {
      const inverse = buildSheetOnlySnapshot(preSheetState?.sheets ? preSheetState : captureSheetSharedState({ syncDom: true }));
      return workspaceHistory.shiftRemoteStep(direction, inverse);
    }

    function exportSheetHistory(limit = 40) {
      const { undo, redo } = workspaceHistory.snapshotStacks();
      const cap = Math.max(1, Math.min(100, Number(limit) || 40));
      const extract = (list) =>
        list
          .filter((rec) => rec && rec.kind === undefined && rec.sheets)
          .slice(-cap)
          .map((rec) => ({
            sheets: cloneSheets(rec.sheets),
            sheetRowCounts: structuredClone(rec.sheetRowCounts || {}),
            sheetColumnWidths: structuredClone(rec.sheetColumnWidths || {}),
            sheetRules: structuredClone(rec.sheetRules || {}),
            sheetLayout: structuredClone(rec.sheetLayout || {}),
            workbookTheme: rec.workbookTheme ?? null,
            date1904: rec.date1904 === true,
            defaultFont: structuredClone(rec.defaultFont ?? null),
            calcOptions: structuredClone(rec.calcOptions ?? null),
            workbookProps: structuredClone(rec.workbookProps ?? null),
            customTableStyles: structuredClone(rec.customTableStyles || {}),
            cellStyles: structuredClone(rec.cellStyles || []),
            definedNames: structuredClone(rec.definedNames || {}),
            sheetOrder: Array.isArray(rec.sheetOrder) ? rec.sheetOrder.slice() : Object.keys(rec.sheets),
          }));
      return { undo: extract(undo), redo: extract(redo) };
    }

    function hydrateSheetHistory(hist) {
      if (!hist || typeof hist !== "object") return false;
      const sizes = workspaceHistory.sizes();
      if (sizes.undo > 0 || sizes.redo > 0) return false;
      for (const state of Array.isArray(hist.undo) ? hist.undo : []) {
        workspaceHistory.pushRemoteRecord(buildSheetOnlySnapshot(state));
      }
      return true;
    }

    function captureSlideSharedState({ syncDom = true } = {}) {
      if (syncDom && getActiveModule() === "SLIDE") {
        const idx = getActiveSlideIndex();
        const cur = slideDeckState[idx];
        if (cur) {
          const titleZone = document.getElementById("slide-title-zone");
          const notesInput = document.getElementById("slide-presenter-notes");
          if (titleZone) cur.title = titleZone.textContent || "";
          if (notesInput) cur.notes = notesInput.value || "";
        }
        getWorkspacePanels().syncActiveSlideDomStylesToDeck();
      }
      host.__CONSORSOFFICE_SLIDE_LISTS__?.ensureUids?.(slideDeckState);
      return { slides: structuredClone(slideDeckState) };
    }

    function applyRemoteSlideState(slideState) {
      if (!slideState || !Array.isArray(slideState.slides) || slideState.slides.length === 0) return false;
      const workspacePanels = getWorkspacePanels();
      const thumbList = document.getElementById("slide-thumb-list");
      const stageFrame = document.querySelector(".slide-stage-frame");
      const mainCol = document.querySelector(".slide-main-col");
      const prevThumbY = thumbList ? Number(thumbList.scrollTop || 0) : 0;
      const prevFrameY = stageFrame ? Number(stageFrame.scrollTop || 0) : 0;
      const prevFrameX = stageFrame ? Number(stageFrame.scrollLeft || 0) : 0;
      const prevMainY = mainCol ? Number(mainCol.scrollTop || 0) : 0;
      const prevMainX = mainCol ? Number(mainCol.scrollLeft || 0) : 0;
      const prevIdx = getActiveSlideIndex();
      const prevSlide = slideDeckState[prevIdx] || null;
      const prevUid = prevSlide?.uid || "";
      const prevSlideJson = JSON.stringify(prevSlide);
      const slideCanvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
      const savedSelectedIds = slideCanvas?.getSelectedIds?.() || [];

      slideDeckState.splice(0, slideDeckState.length, ...structuredClone(slideState.slides));
      host.__CONSORSOFFICE_SLIDE_LISTS__?.ensureUids?.(slideDeckState);

      let targetIdx = prevIdx;
      if (prevUid) {
        const found = slideDeckState.findIndex((s) => s?.uid === prevUid);
        if (found >= 0) targetIdx = found;
      }
      targetIdx = Math.max(0, Math.min(targetIdx, slideDeckState.length - 1));
      const nextSlideJson = JSON.stringify(slideDeckState[targetIdx] || null);

      if (prevUid && nextSlideJson === prevSlideJson && slideDeckState[targetIdx]?.uid === prevUid) {
        // Active slide itself did not change (e.g. peer edited another slide or reordered deck):
        // update index/thumbnails/status/outline without clobbering active DOM focus/caret.
        if (targetIdx !== prevIdx) {
          workspacePanels.renderSlideDeck(targetIdx);
        } else {
          const metaStatus = document.getElementById("slide-meta-status");
          const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
          const tr = codec?.normalizeTransition?.(slideDeckState[targetIdx]?.transition) || "none";
          if (metaStatus) {
            const label = codec?.TRANSITION_LABELS?.[tr] || tr;
            metaStatus.textContent = "슬라이드 " + (targetIdx + 1) + " / " + slideDeckState.length + " · 전환: " + label;
          }
          const statusSlidePos = document.getElementById("status-slide-pos");
          if (statusSlidePos) statusSlidePos.textContent = "슬라이드 " + (targetIdx + 1) + "/" + slideDeckState.length;
          getSlideStudio?.()?.afterRender?.(targetIdx);
          workspacePanels.renderModuleOutline("SLIDE");
          const stage = document.querySelector(".canvas-stage");
          if (stage?.dataset?.splitView === "true") workspacePanels.syncSplitComparePane(stage);
        }
      } else {
        workspacePanels.renderSlideDeck(targetIdx);
        if (savedSelectedIds.length > 0) slideCanvas?.setSelectedIds?.(savedSelectedIds);
      }
      if (thumbList) thumbList.scrollTop = prevThumbY;
      if (stageFrame) {
        stageFrame.scrollTop = prevFrameY;
        stageFrame.scrollLeft = prevFrameX;
      }
      if (mainCol) {
        mainCol.scrollTop = prevMainY;
        mainCol.scrollLeft = prevMainX;
      }
      return true;
    }

    function buildSlideOnlySnapshot(slideState) {
      const snap = captureWorkspaceSnapshot(false, true, { syncDom: false });
      snap.activeModule = "SLIDE";
      snap.activeSlideIndex = getActiveSlideIndex();
      snap.slides = structuredClone(slideState.slides);
      return snap;
    }

    function pushRemoteSlideUndo(slideState) {
      if (!Array.isArray(slideState?.slides) || slideState.slides.length === 0) return false;
      return workspaceHistory.pushRemoteRecord(buildSlideOnlySnapshot(slideState));
    }

    function applyRemoteSlideHistoryStep(direction, preSlideState) {
      const inverse = buildSlideOnlySnapshot(
        Array.isArray(preSlideState?.slides) && preSlideState.slides.length > 0
          ? preSlideState
          : captureSlideSharedState({ syncDom: true })
      );
      return workspaceHistory.shiftRemoteStep(direction, inverse);
    }

    function exportSlideHistory(limit = 40) {
      const { undo, redo } = workspaceHistory.snapshotStacks();
      const cap = Math.max(1, Math.min(100, Number(limit) || 40));
      const extract = (list) =>
        list
          .filter((rec) => rec && rec.kind === undefined && Array.isArray(rec.slides) && rec.slides.length > 0)
          .slice(-cap)
          .map((rec) => ({ slides: structuredClone(rec.slides) }));
      return { undo: extract(undo), redo: extract(redo) };
    }

    function hydrateSlideHistory(hist) {
      if (!hist || typeof hist !== "object") return false;
      const sizes = workspaceHistory.sizes();
      if (sizes.undo > 0 || sizes.redo > 0) return false;
      for (const state of Array.isArray(hist.undo) ? hist.undo : []) {
        workspaceHistory.pushRemoteRecord(buildSlideOnlySnapshot(state));
      }
      return true;
    }

    function captureBaseSharedState() {
      const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBaseStudio?.();
      const state = studio?.getState?.();
      return state ? structuredClone(state) : null;
    }

    function applyRemoteBaseState(baseState) {
      if (!baseState || typeof baseState !== "object") return false;
      const ok = Boolean(host.__CONSORSOFFICE_BASE_BOARD_HOST__?.applyRemoteBaseState?.(baseState));
      if (ok) getWorkspacePanels()?.renderModuleOutline?.("BASE");
      return ok;
    }

    function buildBaseOnlySnapshot(baseState) {
      const snap = captureWorkspaceSnapshot(false, true, { syncDom: false });
      snap.activeModule = "BASE";
      snap.baseState = structuredClone(baseState);
      return snap;
    }

    function pushRemoteBaseUndo(baseState) {
      if (!baseState?.tables) return false;
      return workspaceHistory.pushRemoteRecord(buildBaseOnlySnapshot(baseState));
    }

    function applyRemoteBaseHistoryStep(direction, preBaseState) {
      const state = preBaseState?.tables ? preBaseState : captureBaseSharedState();
      if (!state) return false;
      return workspaceHistory.shiftRemoteStep(direction, buildBaseOnlySnapshot(state));
    }

    function applyBaseCellEditsToState(baseState, tableId, edits) {
      if (!baseState || !Array.isArray(baseState.tables) || !Array.isArray(edits)) return null;
      const clone = structuredClone(baseState);
      const tbl = clone.tables.find((t) => t.id === tableId);
      if (!tbl || !Array.isArray(tbl.records)) return clone;
      const recById = new Map(tbl.records.map((r) => [r.id, r]));
      for (const e of edits) {
        const rec = recById.get(e?.recordId);
        if (!rec || !rec.values || typeof e?.fieldId !== "string") continue;
        if (e.value === undefined) delete rec.values[e.fieldId];
        else rec.values[e.fieldId] = Array.isArray(e.value) ? [...e.value] : e.value;
      }
      return clone;
    }

    function exportBaseHistory(limit = 40) {
      const { undo, redo } = workspaceHistory.snapshotStacks();
      const cap = Math.max(1, Math.min(100, Number(limit) || 40));
      const extract = (list) => {
        const cur = captureBaseSharedState();
        let rolling = cur ? structuredClone(cur) : null;
        const out = [];
        for (let i = list.length - 1; i >= 0 && out.length < cap; i -= 1) {
          const rec = list[i];
          if (!rec) continue;
          if (rec.kind === "base-cells" && rolling) {
            const reconstructed = applyBaseCellEditsToState(rolling, rec.tableId, rec.edits);
            if (reconstructed) {
              out.push(reconstructed);
              rolling = reconstructed;
            }
          } else if (rec.kind === undefined && rec.baseState?.tables) {
            const copy = structuredClone(rec.baseState);
            out.push(copy);
            rolling = copy;
          }
        }
        out.reverse();
        return out;
      };
      return { undo: extract(undo), redo: extract(redo) };
    }

    function hydrateBaseHistory(hist) {
      if (!hist || typeof hist !== "object") return false;
      const sizes = workspaceHistory.sizes();
      if (sizes.undo > 0 || sizes.redo > 0) return false;
      for (const state of Array.isArray(hist.undo) ? hist.undo : []) {
        workspaceHistory.pushRemoteRecord(buildBaseOnlySnapshot(state));
      }
      return true;
    }

    function packBoardSharedPayload(rawState) {
      if (!rawState || typeof rawState !== "object") return null;
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      const nodes = Array.isArray(rawState.nodes) ? structuredClone(rawState.nodes) : [];
      const connectors = Array.isArray(rawState.connectors) ? structuredClone(rawState.connectors) : [];
      const images = {};
      let imageBudget = 12 * 1024 * 1024;
      for (const node of nodes) {
        if (node?.kind !== "image" || !node.imageId || Object.hasOwn(images, node.imageId)) continue;
        const img = utils?.getDocImage?.(node.imageId);
        if (img && typeof img.base64 === "string" && img.base64.length > 0 && img.base64.length <= imageBudget) {
          images[node.imageId] = { base64: img.base64, format: img.format === "jpg" ? "jpg" : "png" };
          imageBudget -= img.base64.length;
        }
      }
      const out = { nodes, connectors };
      if (Object.keys(images).length > 0) out.images = images;
      return out;
    }

    function captureBoardSharedState() {
      const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.();
      const state = studio?.getState?.();
      return state ? packBoardSharedPayload(state) : null;
    }

    function applyRemoteBoardState(boardState) {
      if (!boardState || typeof boardState !== "object") return false;
      const ok = Boolean(host.__CONSORSOFFICE_BASE_BOARD_HOST__?.applyRemoteBoardState?.(boardState));
      if (ok) getWorkspacePanels()?.renderModuleOutline?.("BOARD");
      return ok;
    }

    function buildBoardOnlySnapshot(boardState) {
      const snap = captureWorkspaceSnapshot(false, true, { syncDom: false });
      const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.();
      const vp = studio?.getState?.()?.viewport || { panX: 0, panY: 0, zoom: 100 };
      snap.activeModule = "BOARD";
      snap.boardState = {
        nodes: structuredClone(boardState.nodes || []),
        connectors: structuredClone(boardState.connectors || []),
        viewport: { ...vp },
        ...(boardState.images ? { images: structuredClone(boardState.images) } : {}),
      };
      return snap;
    }

    function pushRemoteBoardUndo(boardState) {
      if (!Array.isArray(boardState?.nodes) || !Array.isArray(boardState?.connectors)) return false;
      return workspaceHistory.pushRemoteRecord(buildBoardOnlySnapshot(boardState));
    }

    function applyRemoteBoardHistoryStep(direction, preBoardState) {
      const state = Array.isArray(preBoardState?.nodes) ? preBoardState : captureBoardSharedState();
      if (!state) return false;
      return workspaceHistory.shiftRemoteStep(direction, buildBoardOnlySnapshot(state));
    }

    function exportBoardHistory(limit = 40) {
      const { undo, redo } = workspaceHistory.snapshotStacks();
      const cap = Math.max(1, Math.min(100, Number(limit) || 40));
      const extract = (list) =>
        list
          .filter((rec) => rec && rec.kind === undefined && rec.boardState && Array.isArray(rec.boardState.nodes))
          .slice(-cap)
          .map((rec) => packBoardSharedPayload(rec.boardState))
          .filter(Boolean);
      return { undo: extract(undo), redo: extract(redo) };
    }

    function hydrateBoardHistory(hist) {
      if (!hist || typeof hist !== "object") return false;
      const sizes = workspaceHistory.sizes();
      if (sizes.undo > 0 || sizes.redo > 0) return false;
      for (const state of Array.isArray(hist.undo) ? hist.undo : []) {
        workspaceHistory.pushRemoteRecord(buildBoardOnlySnapshot(state));
      }
      return true;
    }

    function buildDocOnlySnapshot(docTab) {
      const snap = captureWorkspaceSnapshot(false, true, { syncDom: false });
      snap.activeModule = "DOC";
      snap.docTabs = { ...(snap.docTabs || {}), DOC: structuredClone(docTab) };
      return snap;
    }

    function pushRemoteDocUndo(docTab) {
      if (!docTab) return false;
      return workspaceHistory.pushRemoteRecord(buildDocOnlySnapshot(docTab));
    }

    function applyRemoteDocHistoryStep(direction, preDocTab) {
      const inverse = preDocTab
        ? buildDocOnlySnapshot(preDocTab)
        : (() => {
            const snap = captureWorkspaceSnapshot(false, true, { syncDom: true });
            snap.activeModule = "DOC";
            return snap;
          })();
      return workspaceHistory.shiftRemoteStep(direction, inverse);
    }

    function exportDocHistoryTabs(limit = 40) {
      const { undo, redo } = workspaceHistory.snapshotStacks();
      const cap = Math.max(1, Math.min(100, Number(limit) || 40));
      const extract = (list) =>
        list
          .filter((rec) => rec && rec.kind === undefined && rec.docTabs?.DOC)
          .slice(-cap)
          .map((rec) => structuredClone(rec.docTabs.DOC));
      return { undo: extract(undo), redo: extract(redo) };
    }

    function hydrateDocHistoryTabs(tabs) {
      if (!tabs || typeof tabs !== "object") return false;
      const sizes = workspaceHistory.sizes();
      if (sizes.undo > 0 || sizes.redo > 0) return false;
      for (const tab of Array.isArray(tabs.undo) ? tabs.undo : []) {
        workspaceHistory.pushRemoteRecord(buildDocOnlySnapshot(tab));
      }
      return true;
    }

    function capturePdfSharedState() {
      const workspacePanels = getWorkspacePanels();
      return {
        pdfRotationDeg: ((Math.round(Number(getPdfRotationDeg()) || 0) % 360) + 360) % 360,
        pdfStudio: workspacePanels.capturePdfStudioState(),
      };
    }

    function applyRemotePdfState(pdfState) {
      if (!pdfState || typeof pdfState !== "object" || !pdfState.pdfStudio) return false;
      const workspacePanels = getWorkspacePanels();
      const pane = document.getElementById("pane-pdf");
      const prevScrollTop = pane ? Number(pane.scrollTop || 0) : 0;
      const prevScrollLeft = pane ? Number(pane.scrollLeft || 0) : 0;
      const splitScrolls = [0, 1, 2, 3].map((idx) => {
        const el = document.getElementById(`pdf-split-pane-${idx}`);
        return el ? { el, top: Number(el.scrollTop || 0), left: Number(el.scrollLeft || 0) } : null;
      });
      const rot = typeof pdfState.pdfRotationDeg === "number" ? ((Math.round(pdfState.pdfRotationDeg) % 360) + 360) % 360 : 0;
      applyPdfRotationDom(rot);
      workspacePanels.restorePdfStudioState(pdfState.pdfStudio, { preserveView: true });
      workspacePanels.renderModuleOutline("PDF");
      const stage = document.querySelector(".canvas-stage");
      if (stage?.dataset?.splitView === "true") workspacePanels.syncSplitComparePane(stage);
      if (pane) {
        pane.scrollTop = prevScrollTop;
        pane.scrollLeft = prevScrollLeft;
      }
      for (const s of splitScrolls) {
        if (!s) continue;
        s.el.scrollTop = s.top;
        s.el.scrollLeft = s.left;
      }
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
      if (getPdfEdit?.()?.isActive?.()) {
        void getPdfEdit().syncFromUi().catch(() => {});
      }
      return true;
    }

    function buildPdfOnlySnapshot(pdfState) {
      const snap = captureWorkspaceSnapshot(false, true, { syncDom: false });
      snap.activeModule = "PDF";
      snap.pdfRotationDeg = typeof pdfState.pdfRotationDeg === "number" ? pdfState.pdfRotationDeg : 0;
      snap.pdfStudio = structuredClone(pdfState.pdfStudio);
      return snap;
    }

    function pushRemotePdfUndo(pdfState) {
      if (!pdfState?.pdfStudio) return false;
      return workspaceHistory.pushRemoteRecord(buildPdfOnlySnapshot(pdfState));
    }

    function applyRemotePdfHistoryStep(direction, prePdfState) {
      const inverse = buildPdfOnlySnapshot(
        prePdfState?.pdfStudio ? prePdfState : capturePdfSharedState()
      );
      return workspaceHistory.shiftRemoteStep(direction, inverse);
    }

    function exportPdfHistory(limit = 40) {
      const { undo, redo } = workspaceHistory.snapshotStacks();
      const cap = Math.max(1, Math.min(100, Number(limit) || 40));
      const extract = (list) =>
        list
          .filter((rec) => rec && rec.kind === undefined && rec.pdfStudio)
          .slice(-cap)
          .map((rec) => ({
            pdfRotationDeg: typeof rec.pdfRotationDeg === "number" ? rec.pdfRotationDeg : 0,
            pdfStudio: structuredClone(rec.pdfStudio),
          }));
      return { undo: extract(undo), redo: extract(redo) };
    }

    function hydratePdfHistory(hist) {
      if (!hist || typeof hist !== "object") return false;
      const sizes = workspaceHistory.sizes();
      if (sizes.undo > 0 || sizes.redo > 0) return false;
      for (const state of Array.isArray(hist.undo) ? hist.undo : []) {
        workspaceHistory.pushRemoteRecord(buildPdfOnlySnapshot(state));
      }
      return true;
    }

    return {
      enqueueWorkspaceHistoryOp,
      getHistoryMutationEpoch,
      beginHistoryGroup: () => workspaceHistory.beginGroup(),
      endHistoryGroup: () => workspaceHistory.endGroup(),
      sheetHistory,
      pushRawUndoSnapshot,
      commitDeferredUndoSnapshot,
      captureWorkspaceSnapshot,
      pushUndoSnapshot,
      pushRibbonUndoSnapshot: pushUndoSnapshot,
      restoreWorkspaceSnapshot,
      performWorkspaceUndo: () => workspaceHistory.undo(),
      performWorkspaceRedo: () => workspaceHistory.redo(),
      pushRemoteDocUndo,
      applyRemoteDocHistoryStep,
      isHistoryStepping: () => workspaceHistory?.isStepping?.() === true,
      exportDocHistoryTabs,
      hydrateDocHistoryTabs,
      captureSheetSharedState,
      applyRemoteSheetState,
      pushRemoteSheetUndo,
      applyRemoteSheetHistoryStep,
      exportSheetHistory,
      hydrateSheetHistory,
      captureSlideSharedState,
      applyRemoteSlideState,
      pushRemoteSlideUndo,
      applyRemoteSlideHistoryStep,
      exportSlideHistory,
      hydrateSlideHistory,
      captureBaseSharedState,
      applyRemoteBaseState,
      pushRemoteBaseUndo,
      applyRemoteBaseHistoryStep,
      exportBaseHistory,
      hydrateBaseHistory,
      captureBoardSharedState,
      applyRemoteBoardState,
      pushRemoteBoardUndo,
      applyRemoteBoardHistoryStep,
      exportBoardHistory,
      hydrateBoardHistory,
      capturePdfSharedState,
      applyRemotePdfState,
      pushRemotePdfUndo,
      applyRemotePdfHistoryStep,
      exportPdfHistory,
      hydratePdfHistory,
      packBoardSharedPayload,
      applyModuleAccent,
      applyPdfRotationDom,
      activatePaneInternal,
      activatePane,
      executeTrackedRibbonCommand,
      bindPdfHighlightDialog,
      setMaxSteps: (limit) => workspaceHistory?.setMaxSteps?.(limit),
      enforceStepCaps: () => workspaceHistory?.enforceStepCaps?.(),
      setOnHistoryRecordCommitted: (fn, onRetract) => workspaceHistory?.setOnRecordCommitted?.(fn, onRetract),
      addHistoryRecordCommittedListener: (fn) => workspaceHistory?.addRecordCommittedListener?.(fn),
      setOnBeforeHistoryStep: (fn) => workspaceHistory?.setOnBeforeStep?.(fn),
      setOnHistoryStepCompleted: (fn) => workspaceHistory?.setOnStepCompleted?.(fn),
    };
  }

  host.__CONSORSOFFICE_CREATE_RIBBON_HISTORY__ = createRibbonHistory;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
