// 드래그 커밋 스로틀: 오픈소스 슬라이더 패턴을 각색 (출처는 THIRD_PARTY_NOTICES.md 참조).
// The status bar zoom slider previews the dragged value at once, commits the zoom at most every
// 50 ms while dragging, and flushes the last value when the drag ends; the rest is ConsorsOffice's.
(function (host) {
  "use strict";

  // Studio chrome controls, menu bar / typography bindings, and icon command dispatch
  // (extracted from workspace-tools.js, PD-483).
  const LS_STEPS = [100, 115, 150, 200, 250, 300];
  const LS_STEPS_REV = [...LS_STEPS].reverse();
  const STUDIO_QUICK_REDIRECT = {
    palette: "btn-command-palette",
    "zoom-in": "btn-zoom-in", "zoom-out": "btn-zoom-out", "zoom-fit-page": "btn-zoom-fit-page", "zoom-fit-width": "btn-zoom-fit-width",
    "ctrl-marks": "btn-toggle-ctrl-marks", "para-marks": "btn-toggle-para-marks", "doc-grid": "btn-toggle-doc-grid",
    "copilot-toggle": "btn-copilot-toggle",
    "smart-diagnose": "btn-smart-diagnose", "scrub-pii": "btn-scrub-pii", "security-audit": "btn-run-security-audit", "view-theme": "btn-theme-toggle",
  };
  // Menu command -> tool dialog (PD-098 step 3b); the action buttons keep their ids.
  const TOOL_DIALOGS = { "smart-diagnose": "smart-dialog", "scrub-pii": "pii-dialog", "security-audit": "security-dialog", "bench-run": "bench-dialog", "view-outline": "outline-dialog" };
  // Menu command -> app-provided action.
  const STUDIO_DIRECT_ACTIONS = { "studio-save": "save", "studio-save-as": "saveAs", "studio-undo": "undo", "studio-redo": "redo", "bench-run": "benchmark", find: "find", replace: "replace", print: "print" };
  const EMBED_BLIND_TOOLS = new Set(["scrub-pii", "security-audit"]);
  const PAGE_FRAME_COMMANDS = { "mod-header": "header", "mod-footer": "footer" };
  const PAGES_FIELD_COMMANDS = { "pages-page-number": "page", "pages-total-pages": "pages" };
  // `target`: the ribbon command a module runs for it (`hwp` tells which module); none means the page inserts it itself.
  const INSERT_MOD_DISPATCH = {
    "mod-symbol": { label: "기호 삽입" },
    "mod-footnote": { hwp: false, target: "doc-mod-footnote", label: "각주" },
  };
  const RESTRICTED_TABLE_ALLOW = new Set(["review-prev", "review-next", "comment-prev", "comment-next", "comment-show", "comment-delete", "note-next-footnote", "note-prev-footnote", "note-next-endnote", "note-prev-endnote", "note-show", "doc-balloon-all", "doc-balloon-comments", "doc-balloon-inline"]);
  const PARA_LIST_CMDS = {
    "para-numbering": ["ordered", "문단 번호 서식 적용 완료", "번호 매기기 서식 적용 완료"],
    "para-bullet": ["bullet", "글머리표 서식 적용 완료", "글머리 기호 서식 적용 완료"],
    "para-checklist": ["task", "체크리스트 서식 적용 완료", "체크리스트 서식 적용 완료"],
  };
  const PARA_INDENT_CMDS = {
    "indent-in": [16, "한 수준 증가 적용 완료", "들여쓰기 늘림 적용 완료", "들여쓰기 늘림 적용 완료"],
    "indent-out": [-16, "한 수준 감소 적용 완료", "들여쓰기 줄임 적용 완료", "들여쓰기 줄임 적용 완료"],
  };

  function createWorkspaceToolsChrome(deps, panelHooks, shared) {
    const {
      document,
      invokeIpc,
      slideDeckState,
      extractEditableDocumentText,
      sheetController,
      getActiveModule,
      getHwpHost,
      getHwpSession,
      enqueueWorkspaceHistoryOp,
      captureWorkspaceSnapshot,
      commitDeferredUndoSnapshot,
      runStudioClipboardCommand,
      insertTextAtSelection,
      getDocRuns,
      getDocTable,
    } = deps;
    const { saveActiveDocTabState, getFocusedDocBlock, syncActiveSlideDomStylesToDeck } = panelHooks;
    const {
      computeSmartStats,
      renderPageStatus,
      resolveSaveFileBase,
      buildConversionContent,
      convertForSave,
      deliverSavedFile,
      describeConversionSpec,
      describeApproximatedAlign,
      setStatusFeedback,
    } = shared;

    let insertModeLabel = "삽입";
    let studioActions = {};

    function withDocStyleUndo(mutateFn) {
      const curMod = getActiveModule();
      if (curMod !== "DOC" && curMod !== "HWP") return;
      const pre = typeof captureWorkspaceSnapshot === "function" ? captureWorkspaceSnapshot(false) : null;
      mutateFn();
      saveActiveDocTabState();
      if (pre && typeof commitDeferredUndoSnapshot === "function") commitDeferredUndoSnapshot(pre);
    }

    function resolveActiveDocBlock(editor) {
      return (typeof getFocusedDocBlock === "function" && getFocusedDocBlock(editor)) || editor?.querySelector("p") || null;
    }

    function toggleEditorDatasetBtn(btn, editor, key) {
      if (!btn) return;
      withDocStyleUndo(() => {
        const next = !btn.classList.contains("active");
        btn.classList.toggle("active", next);
        btn.setAttribute("aria-pressed", next ? "true" : "false");
        if (editor) editor.dataset[key] = next ? "true" : "false";
      });
    }

    const docBlocked = (ed) => getActiveModule() === "DOC" && Boolean(host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(document, ed));

    function execStudioClipboardCmd(cmd) {
      if (!cmd.startsWith("clip-")) return false;
      if (cmd !== "clip-copy" && docBlocked()) return true;
      if (typeof runStudioClipboardCommand === "function") void Promise.resolve(runStudioClipboardCommand(cmd, withDocStyleUndo)).catch(() => {});
      return true;
    }

    function execStudioParaCmd(cmd, fb, isDocMod, curMod, editor) {
      const list = PARA_LIST_CMDS[cmd], ind = PARA_INDENT_CMDS[cmd];
      if (!list && !ind && cmd !== "para-shape") return false;
      if (!isDocMod || docBlocked(editor)) return true;
      const isHwp = curMod === "HWP";
      if (list) {
        if (getDocRuns().toggleList(list[0]).changed) { computeSmartStats(); if (fb) fb.textContent = isHwp ? list[1] : list[2]; }
      } else if (ind) {
        getDocRuns().shiftIndent(ind[0]);
        if (fb) fb.textContent = isHwp ? ind[1] : ind[2];
      } else {
        document.getElementById("btn-align-justify")?.click();
        if (fb) fb.textContent = isHwp ? "양쪽 정렬 적용 완료" : "양쪽 맞춤 적용 완료";
      }
      return true;
    }

    function applyFallbackInsertMod(cmd) {
      if (cmd === "mod-footnote") {
        if (host.__CONSORSOFFICE_DOC_NOTES_API__?.openNoteDialog) host.__CONSORSOFFICE_DOC_NOTES_API__.openNoteDialog("footnote");
        else host.__CONSORSOFFICE_DOC_NOTES_API__?.insertNote?.("footnote", undefined, { undo: false, feedback: false });
        computeSmartStats();
      }
    }

    // The header and footer commands edit the page frame in place (`doc-page-frame.js`); the Hangul window's
    // editor has its own commands for them, which the native menu and the command search send to it.
    function execStudioInsertModCmd(cmd, editor, _textTarget, fb, onStudioCmd, curMod, isDocMod) {
      const frameKind = PAGE_FRAME_COMMANDS[cmd];
      if (frameKind) {
        if (isDocMod && !docBlocked(editor)) deps.getDocPageFrame?.().open(frameKind);
        return true;
      }
      const pageField = PAGES_FIELD_COMMANDS[cmd];
      if (pageField) {
        const frame = deps.getDocPageFrame?.();
        if (isDocMod && !docBlocked(editor) && frame) {
          if (!frame.isEditing?.()) frame.open("footer");
          frame.insertField(pageField);
        }
        return true;
      }
      const spec = INSERT_MOD_DISPATCH[cmd];
      if (!spec) return false;
      if (cmd === "mod-symbol") {
        if (!docBlocked(editor)) symbolDialog?.openSymbolDialog?.();
        return true;
      }
      if (!isDocMod || docBlocked(editor)) return true;
      if (spec.target && (curMod === "HWP") === spec.hwp && typeof onStudioCmd === "function") {
        onStudioCmd(spec.target);
        return true;
      }
      withDocStyleUndo(() => applyFallbackInsertMod(cmd));
      if (fb) fb.textContent = spec.label;
      return true;
    }

    function openToolDialog(dialogId) {
      if (dialogId === "outline-dialog") {
        panelHooks.renderModuleOutline?.(getActiveModule());
        host.__CONSORSOFFICE_DOCKED_PANELS__?.openDocked?.("outline-dialog", document);
        host.__CONSORSOFFICE_DOC_READING_MODE__?.onOutlineOpened?.();
        return;
      }
      const dialog = document.getElementById(dialogId);
      if (typeof dialog?.showModal === "function" && !dialog.open) dialog.showModal();
    }

    const symbolDialog = host.__CONSORSOFFICE_CREATE_DOC_SYMBOL_DIALOG__?.({
      document,
      getActiveModule,
      getSheetController: () => sheetController,
      getDocRuns,
      getDocPages: deps.getDocPages,
      getSlideDeckCount: () => slideDeckState.length,
      extractEditableDocumentText,
      resolveActiveDocBlock,
      insertTextAtSelection,
      withDocStyleUndo,
      computeSmartStats,
      syncActiveSlideDomStylesToDeck,
      openToolDialog,
      closeDialog: (id) => document.getElementById(id)?.close?.(),
      setFeedback: (text) => {
        const fbEl = document.getElementById("status-command-feedback");
        if (fbEl) fbEl.textContent = text;
      },
    });

    const docDialogsExt = host.__CONSORSOFFICE_CREATE_DOC_DIALOGS_EXT__?.({
      document,
      getDocRuns,
      getDocTable,
      insertTextAtSelection,
      withDocStyleUndo,
      computeSmartStats,
      renderModuleOutline: (mod) => panelHooks.renderModuleOutline?.(mod),
      getActiveModule,
      openToolDialog,
      closeDialog: (id) => document.getElementById(id)?.close?.(),
      setFeedback: (text) => {
        const fbEl = document.getElementById("status-command-feedback");
        if (fbEl) fbEl.textContent = text;
      },
    });

    host.__CONSORSOFFICE_DOC_LINKED_DATA__ = {
      refresh: (editor) => docDialogsExt?.refreshLinkedData?.(editor) ?? 0,
    };

    function dispatchStudioIconCmd(cmd, editor, onStudioCmd) {
      if (!cmd) return;
      if (host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run(cmd)) return;
      // These two inspect the page's own fallback DOM: with the embedded editor active that DOM is hidden and a scan would report a false "clean".
      if (EMBED_BLIND_TOOLS.has(cmd) && getActiveModule() === "HWP" && getHwpHost?.()?.isEmbedActive()) return;
      if (TOOL_DIALOGS[cmd]) openToolDialog(TOOL_DIALOGS[cmd]);
      const direct = STUDIO_DIRECT_ACTIONS[cmd];
      if (direct) return void studioActions[direct]?.();
      if (getDocTable().handles(cmd)) return void ((RESTRICTED_TABLE_ALLOW.has(cmd) || !docBlocked(editor)) && getDocTable().run(cmd));
      const redirectId = STUDIO_QUICK_REDIRECT[cmd];
      if (redirectId) return void document.getElementById(redirectId)?.click();
      if (TOOL_DIALOGS[cmd]) return;
      const curMod = getActiveModule();
      const isDocMod = curMod === "DOC" || curMod === "HWP";
      const fb = document.getElementById("status-command-feedback");
      const blk = resolveActiveDocBlock(editor);
      const textTarget = blk?.querySelector?.(".eo-h-title") || blk;
      if (execStudioClipboardCmd(cmd)) return;
      if (execStudioParaCmd(cmd, fb, isDocMod, curMod, editor)) return;
      if (host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run(cmd, { editor, document, runs: getDocRuns(), module: curMod, slideDeckState, captureWorkspaceSnapshot, commitDeferredUndoSnapshot, invokeIpc })) return;
      if (execStudioInsertModCmd(cmd, editor, textTarget, fb, onStudioCmd, curMod, isDocMod)) return;
      if (cmd === "font-dialog") return void (curMod === "DOC" && !docBlocked(editor) && host.__CONSORSOFFICE_DOC_FONT_DIALOG__?.open(getDocRuns(), document));
      const runProp = { "home-strike": "strike", "home-superscript": "superscript", "home-subscript": "subscript" }[cmd];
      if (runProp) return void ((curMod === "DOC" ? !docBlocked(editor) : curMod === "HWP" && runProp === "strike") && getDocRuns().toggle(runProp));
      if (typeof onStudioCmd === "function") onStudioCmd(cmd);
    }

    host.__CONSORSOFFICE_COMMAND_REGISTRY__?.register?.("doc.paragraph-dialog", () => {
      dispatchStudioIconCmd("para-dialog", document.getElementById("doc-editor"), null);
    }, { label: "단락" });

    const applyStudioLineSpacing = (pct) => { if (!docBlocked()) getDocRuns().setLineSpacing(pct); };

    // Font, size, color, highlight and strikethrough act on the selection only (run model).
    function bindCharacterRunControls() {
      const editRuns = (fn) => { if (!docBlocked()) fn(getDocRuns()); };
      const sizeInput = document.getElementById("doc-font-size-input");
      document.getElementById("doc-font-select")?.addEventListener("change", (ev) => editRuns((r) => r.setFont(ev.target.value)));
      sizeInput?.addEventListener("change", () => editRuns((r) => r.setSize(Number.parseFloat(sizeInput.value))));
      sizeInput?.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault?.();
        editRuns((r) => r.setSize(Number.parseFloat(sizeInput.value)));
      });
      document.getElementById("btn-size-up")?.addEventListener("click", () => editRuns((r) => r.bumpSize(1)));
      document.getElementById("btn-size-down")?.addEventListener("click", () => editRuns((r) => r.bumpSize(-1)));
      document.getElementById("btn-stylebar-strike")?.addEventListener("click", () => editRuns((r) => r.toggle("strike")));
      document.getElementById("btn-stylebar-sup")?.addEventListener("click", () => editRuns((r) => r.toggle("superscript")));
      document.getElementById("btn-stylebar-sub")?.addEventListener("click", () => editRuns((r) => r.toggle("subscript")));
      const colorPicker = host.__CONSORSOFFICE_COLOR_PICKER__;
      [["btn-stylebar-textcolor", "doc-textcolor-host", "color", { remember: true }], ["btn-stylebar-highlight", "doc-highlight-host", "highlight", { clear: true }]].forEach(([btnId, hostId, prop, options]) => {
        const btn = document.getElementById(btnId);
        btn?.addEventListener("click", () => editRuns((r) => r.toggleColor(prop)));
        const hostEl = document.getElementById(hostId);
        if (!hostEl) return;
        colorPicker.setupColorPicker(hostEl, (color) => {
          if (docBlocked()) return;
          if (btn) btn.style.borderBottomColor = color || "";
          getDocRuns().setColor(prop, color);
        }, options);
      });
    }

    function bindLineSpacingDoubleClick(editor, lsSelect) {
      if (!lsSelect) return;
      lsSelect.addEventListener("dblclick", (ev) => {
        ev.preventDefault?.();
        if (docBlocked(editor)) return;
        const hostEl = lsSelect.parentElement?.classList?.contains?.("custom-select") ? lsSelect.parentElement : lsSelect;
        if (!hostEl?.parentElement) return;
        const input = document.createElement("input");
        input.type = "text";
        input.className = "sb-select sb-ls-select";
        input.setAttribute("aria-label", "줄 간격 직접 입력");
        input.value = lsSelect.value || "108";
        hostEl.hidden = true;
        hostEl.parentElement.insertBefore(input, hostEl);
        input.focus?.();
        input.select?.();
        let done = false;
        const finish = (apply) => {
          if (done) return;
          done = true;
          const num = Number.parseInt(input.value, 10);
          if (apply && Number.isFinite(num) && num > 0) applyStudioLineSpacing(num);
          input.remove?.();
          hostEl.hidden = false;
        };
        input.addEventListener("keydown", (ke) => {
          if (ke.key === "Enter") { ke.preventDefault?.(); finish(true); }
          else if (ke.key === "Escape") { ke.preventDefault?.(); finish(false); }
        });
        input.addEventListener("blur", () => finish(true));
      });
    }

    function bindStudioTypographyControls(editor) {
      document.getElementById("doc-style-select")?.addEventListener("change", (ev) => { if (!docBlocked(editor)) getDocRuns().setStyle(ev.target.value); });
      bindCharacterRunControls();
      const lsSelect = document.getElementById("doc-linespacing-select");
      lsSelect?.addEventListener("change", () => { if (!docBlocked(editor)) host.__CONSORSOFFICE_DOC_LINE_SPACING__.chooseFromSelect(lsSelect, getDocRuns(), document); });
      bindLineSpacingDoubleClick(editor, lsSelect);
      document.getElementById("btn-ls-up")?.addEventListener("click", () => {
        const cur = Number.parseInt(lsSelect?.value || "108", 10) || 108;
        applyStudioLineSpacing(LS_STEPS.find((s) => s > cur) || 300);
      });
      document.getElementById("btn-ls-down")?.addEventListener("click", () => {
        const cur = Number.parseInt(lsSelect?.value || "108", 10) || 108;
        applyStudioLineSpacing(LS_STEPS_REV.find((s) => s < cur) || 100);
      });
      [["doc-space-before-input", "before"], ["doc-space-after-input", "after"]].forEach(([id, which]) => {
        const input = document.getElementById(id);
        if (!input) return;
        const apply = () => { if (!docBlocked(editor)) getDocRuns().setSpacing(which, Number.parseFloat(input.value)); };
        input.addEventListener("change", apply);
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") { ev.preventDefault?.(); apply(); }
        });
      });
    }

    function toggleDocManuscriptGrid(docGridBtn, editor) {
      withDocStyleUndo(() => {
        const next = !docGridBtn.classList.contains("active");
        docGridBtn.classList.toggle("active", next);
        docGridBtn.setAttribute("aria-pressed", next ? "true" : "false");
        editor.classList.toggle("manuscript-grid", next);
        const hwpPreview = document.getElementById("hwp-manuscript-preview");
        if (hwpPreview) {
          hwpPreview.classList.toggle("manuscript-grid", next);
          hwpPreview.hidden = getActiveModule() !== "HWP" || !next;
        }
      });
    }

    const menuKeyboard = host.__CONSORSOFFICE_CREATE_MENU_KEYBOARD__({ document });

    function bindStudioMenuBar(editor, onStudioCmd) {
      menuKeyboard.bind();
      for (const item of document.querySelectorAll(".md-item[data-studio-menu-cmd]")) {
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          menuKeyboard.closeAll();
          if (item.getAttribute("aria-disabled") === "true") return;
          const command = item.dataset.eoCommand;
          if (command && host.__CONSORSOFFICE_COMMAND_REGISTRY__?.tryRun?.(command, { item, editor })) return;
          dispatchStudioIconCmd(item.dataset.studioMenuCmd, editor, onStudioCmd);
        });
      }
      // rhwp-studio: with a menu open, a single unmodified key runs the item whose shortcut label is that key.
      host.addEventListener?.("keydown", (ev) => {
        if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey || !ev.key || ev.key.length !== 1) return;
        const open = document.querySelector(".menu-item.open");
        if (!open) return;
        const key = ev.key.toUpperCase();
        const hit = Array.from(open.querySelectorAll(".md-item[data-studio-menu-cmd]")).find(
          (item) => item.getAttribute("aria-disabled") !== "true" && item.querySelector(".md-shortcut")?.textContent.toUpperCase() === key
        );
        if (!hit) return;
        ev.preventDefault?.();
        hit.click();
      });
    }

    function toggleStudioInsertMode(insertBtn) {
      insertModeLabel = insertModeLabel === "삽입" ? "수정" : "삽입";
      if (insertBtn) {
        insertBtn.textContent = insertModeLabel;
        insertBtn.setAttribute("aria-pressed", insertModeLabel === "수정" ? "true" : "false");
      }
      renderPageStatus();
    }

    function bindDocOverwriteListener(editor) {
      editor?.addEventListener("beforeinput", (ev) => symbolDialog?.handleOverwriteBeforeInput?.(ev, editor, insertModeLabel));
    }

    function setupStudioChromeControls(applyZoomPercent, onStudioCmd, actions) {
      studioActions = actions || {};
      const editor = document.getElementById("doc-editor");
      host.__CONSORSOFFICE_EXPORT_UI__?.createController?.({
        document,
        getActiveModule,
        getPdfEdit: deps.getPdfEdit,
        getHwpHost,
        getHwpSession,
        enqueueWorkspaceHistoryOp: deps.runExclusive || enqueueWorkspaceHistoryOp,
        resolveSaveFileBase,
        buildConversionContent,
        convertForSave,
        deliverSavedFile,
        describeConversionSpec,
        describeApproximatedAlign,
        setStatusFeedback,
        commitPendingSheetCell: () => sheetController.commitPendingFocusedSheetCell(true),
        closeMenus: () => menuKeyboard.closeAll(),
      })?.bind?.();
      document.addEventListener?.("selectionchange", () => {
        if (getActiveModule() === "DOC" || getActiveModule() === "HWP") renderPageStatus();
      });
      let statusRefreshQueued = false;
      const scheduleStatusRefresh = () => {
        if (statusRefreshQueued) return;
        statusRefreshQueued = true;
        const run = () => {
          statusRefreshQueued = false;
          if (getActiveModule() === "DOC" || getActiveModule() === "HWP") renderPageStatus();
        };
        if (typeof host.queueMicrotask === "function") host.queueMicrotask(run);
        else if (typeof host.Promise === "function") host.Promise.resolve().then(run);
        else host.setTimeout(run, 0);
      };
      editor?.addEventListener?.("input", scheduleStatusRefresh);
      for (const closer of document.querySelectorAll("[data-dialog-close]")) closer.addEventListener("click", () => closer.closest("dialog")?.close?.());
      bindStudioMenuBar(editor, onStudioCmd);
      for (const btn of document.querySelectorAll("#icon-toolbar [data-studio-cmd]")) btn.addEventListener("click", () => { if (!btn.disabled) dispatchStudioIconCmd(btn.dataset.studioCmd, editor, onStudioCmd); });
      bindStudioTypographyControls(editor);
      for (const [id, key] of [["btn-toggle-ctrl-marks", "showCtrlMarks"], ["btn-toggle-para-marks", "showParaMarks"]]) {
        const btn = document.getElementById(id);
        btn?.addEventListener("click", () => toggleEditorDatasetBtn(btn, editor, key));
      }
      for (const mode of ["left", "center", "right", "justify", "distribute", "divide"]) {
        document.getElementById("btn-align-" + mode)?.addEventListener("click", () => { if (!docBlocked(editor)) getDocRuns().setAlign(mode); });
      }
      const docGridBtn = document.getElementById("btn-toggle-doc-grid");
      if (docGridBtn && editor) docGridBtn.addEventListener("click", () => toggleDocManuscriptGrid(docGridBtn, editor));
      const insertBtn = document.getElementById("status-insert-mode");
      insertBtn?.addEventListener("click", () => toggleStudioInsertMode(insertBtn));
      host.addEventListener("keydown", (ev) => {
        const hasModal = host.__CONSORSOFFICE_DOCKED_PANELS__?.hasForegroundModal?.(document) ?? Boolean(document.querySelector("dialog[open]"));
        if (ev.key === "Insert" && !hasModal) toggleStudioInsertMode(insertBtn);
      });
      document.getElementById("status-word-count")?.addEventListener("click", () => symbolDialog?.openStatsDialog?.());
      document.getElementById("status-studio-pos")?.addEventListener("click", () => {
        document.getElementById("btn-doc-outline")?.click?.();
        openToolDialog("outline-dialog");
      });
      const applyZoom = (pct, mode) => { applyZoomPercent?.(pct, mode); getDocRuns()?.syncRuler?.((Number(pct) || 100) / 100); };
      const zoomLabel = document.getElementById("status-zoom-label");
      zoomLabel?.addEventListener("click", () => applyZoom(100));
      const zoomSlider = document.getElementById("status-zoom-slider");
      if (zoomSlider && typeof applyZoomPercent === "function") {
        // Adapted from the slider commit throttle named in the file header (Apache-2.0, see
        // THIRD_PARTY_NOTICES.md): the dragged value is shown at once and the expensive canvas zoom is
        // committed at most every 50 ms, then flushed on release.
        const DRAG_COMMIT_INTERVAL_MS = 50;
        const zoomWrap = zoomSlider.parentElement?.classList?.contains("stb-zoom-range-wrap") ? zoomSlider.parentElement : null;
        const setTimer = typeof host.setTimeout === "function" ? host.setTimeout.bind(host) : setTimeout;
        const clearTimer = typeof host.clearTimeout === "function" ? host.clearTimeout.bind(host) : clearTimeout;
        let dragCommitTimer = null;
        let dragging = false;
        let pendingDragValue = null;
        const readSliderValue = () => {
          const pct = Math.round(Number(zoomSlider.value));
          return Number.isFinite(pct) && pct > 0 ? pct : 100;
        };
        const previewZoom = (pct) => {
          if (zoomLabel) zoomLabel.textContent = `${pct}%`;
        };
        const clearDragCommitTimer = () => {
          if (dragCommitTimer !== null) {
            clearTimer(dragCommitTimer);
            dragCommitTimer = null;
          }
        };
        const commitDragValue = (pct) => {
          const current = Number(host.__CONSORSOFFICE_ZOOM__?.current?.());
          if (Number.isFinite(current) && current === pct) return;
          applyZoom(pct);
        };
        const flushDragCommit = () => {
          clearDragCommitTimer();
          const next = pendingDragValue;
          pendingDragValue = null;
          if (next !== null) commitDragValue(next);
        };
        const scheduleDragCommit = (pct) => {
          pendingDragValue = pct;
          if (dragCommitTimer !== null) return;
          dragCommitTimer = setTimer(() => {
            dragCommitTimer = null;
            const pending = pendingDragValue;
            pendingDragValue = null;
            if (pending !== null) commitDragValue(pending);
          }, DRAG_COMMIT_INTERVAL_MS);
        };
        const beginDrag = () => {
          if (dragging) return;
          dragging = true;
          zoomWrap?.setAttribute?.("data-zooming", "1");
        };
        const endDrag = () => {
          if (!dragging) return;
          dragging = false;
          zoomWrap?.removeAttribute?.("data-zooming");
          flushDragCommit();
        };
        zoomSlider.addEventListener("pointerdown", beginDrag);
        zoomSlider.addEventListener("input", () => {
          const pct = readSliderValue();
          if (!dragging) {
            applyZoom(pct);
            return;
          }
          previewZoom(pct);
          scheduleDragCommit(pct);
        });
        zoomSlider.addEventListener("change", () => { if (dragging) endDrag(); });
        zoomSlider.addEventListener("pointerup", endDrag);
        zoomSlider.addEventListener("pointercancel", endDrag);
        zoomSlider.addEventListener("lostpointercapture", endDrag);
        host.addEventListener?.("pointerup", endDrag);
        host.addEventListener?.("pointercancel", endDrag);
        zoomSlider.addEventListener("keydown", (ev) => {
          const cur = Number(zoomSlider.value) || 100;
          const next = { PageUp: cur + 10, PageDown: cur - 10, Home: -1e9, End: 1e9, ArrowUp: cur + 5, ArrowRight: cur + 5, ArrowDown: cur - 5, ArrowLeft: cur - 5 }[ev.key];
          if (next === undefined) return;
          ev.preventDefault?.();
          applyZoom(next);
        });
      }
      for (const [id, pct, mode] of [
        ["btn-zoom-fit-width", 120, "width"],
        ["btn-zoom-fit-page", 100, "page"],
        ["btn-slide-fit-window", 100, "page"],
      ]) {
        document.getElementById(id)?.addEventListener("click", () => {
          if (getActiveModule() === "BOARD") { host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.()?.fitAll?.(); return; }
          applyZoom(symbolDialog?.computeFitZoom?.(editor, mode, pct) ?? pct, mode);
        });
      }
    }

    return {
      openToolDialog,
      setupStudioChromeControls,
      bindDocOverwriteListener,
      runStudioCommand: (cmd) => dispatchStudioIconCmd(cmd, document.getElementById("doc-editor"), null),
      openStatsDialog: (smartRes) => symbolDialog?.openStatsDialog?.(smartRes),
      openDocMailMergeDialog: (onSubmit) => docDialogsExt?.openMailMergeDialog?.(onSubmit),
      mergeTokensInDom: (docEditor, values, options) => docDialogsExt?.mergeTokensInDom?.(docEditor, values, options) ?? 0,
      openDocShapeDialog: () => docDialogsExt?.openShapeDialog?.(),
      openDocChartDialog: () => docDialogsExt?.openChartDialog?.(),
      openDocFnDialog: () => docDialogsExt?.openFnWizardDialog?.(),
      getCaretLineCol: () => symbolDialog?.caretLineCol,
      getInsertModeLabel: () => insertModeLabel,
    };
  }

  host.__CONSORSOFFICE_CREATE_WORKSPACE_TOOLS_CHROME__ = createWorkspaceToolsChrome;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
