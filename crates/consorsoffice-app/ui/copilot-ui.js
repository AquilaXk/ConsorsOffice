// ConsorsOffice 코파일럿 우측 패널 컨트롤러(폭 리사이저·대화 스레드·모드 선택기·실행 루프·연출기 오케스트레이션) (PD-253, PD-388).

(function (host) {
  "use strict";

  const SUPPORTED_MODULES = new Set(["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"]);
  const MIN_WIDTH = 280, MAX_WIDTH = 520, DEFAULT_WIDTH = 320, MAX_MESSAGES = 64, MAX_HISTORY_ITEMS = 16;
  // 엔진이 받는 질문의 상한(UTF-8 바이트). 글자 수가 아니라 바이트로 맞춘다(`copilot-text.js` `clipUtf8Bytes`).
  const MAX_PROMPT_BYTES = 16384;
  // The selection commands (the engine writes the instruction for each id, `copilot/prompt.rs`).
  const SELECTION_COMMANDS = Object.freeze([
    { id: "rewrite", label: "다시 쓰기" }, { id: "summarize", label: "요약" },
    { id: "shorten", label: "더 짧게" }, { id: "lengthen", label: "더 길게" },
    { id: "fix_spelling", label: "맞춤법 수정" }, { id: "translate", label: "번역" },
    { id: "visualize_table", label: "표로 시각화", docOnly: true },
  ]);
  const COMMAND_MODULES = new Set(["DOC", "HWP", "SLIDE"]);
  const FAST_SELECTION_COMMANDS = new Set(["fix_spelling", "shorten", "translate"]);
  const TITLE_MAX_CHARS = 40, MAX_INPUT_ROWS = 5;

  function createCopilotUi(deps) {
    const { document, invokeIpc, canStreamIpc, getActiveModule, isImeComposing, setStatusFeedback } = deps;
    const revisionsApi = host.__CONSORSOFFICE_COPILOT_REVISIONS__;
    let revisionsPanel = null;
    const revisionStore = revisionsApi?.createRevisionStore?.({
      document, docTabStore: deps.docTabStore, sheetDataStore: deps.sheetDataStore, captureSnapshot: deps.captureWorkspaceSnapshot,
      restoreSnapshot: deps.restoreWorkspaceSnapshot, commitDeferredUndoSnapshot: deps.commitDeferredUndoSnapshot,
      getHistoryMutationEpoch: deps.getHistoryMutationEpoch, getActiveModule,
      syncAfterRestore: (mod) => { host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.(); host.__CONSORSOFFICE_COPILOT_INLINE__?.markPagesLossDirty?.(document); if (mod === "SHEET" || getActiveModule() === "SHEET") void deps.getSheetController?.()?.recalculateActiveSheetFormulas?.({ updateFocusedDisplay: true }); deps.noteActivity?.(); syncSelectionBadge({ forcePages: true }); },
      onChange: () => revisionsPanel?.render(),
    }) || null;
    const onAiEditCommitted = (info) => revisionStore?.recordAiEdit(info);
    const onAiTurnUndone = (info) => revisionStore?.recordExternalAiRevert(info);
    const prefsApi = host.__CONSORSOFFICE_COPILOT_PREFS__;
    const uiPrefsStore = prefsApi?.createCopilotPrefsStore?.({ catalog: host.__CONSORSOFFICE_COPILOT_CATALOG__ }) || null;
    let hideAiCursorOverride = null;
    let activeCursorInstance = null;
    const isAiCursorHidden = () => {
      if (hideAiCursorOverride !== null) return hideAiCursorOverride;
      return Boolean(uiPrefsStore?.getHideAiCursor?.());
    };
    const setAiCursorHidden = (next) => {
      hideAiCursorOverride = Boolean(next);
      void uiPrefsStore?.setHideAiCursor?.(hideAiCursorOverride);
      activeCursorInstance?.setHiddenByPref?.(hideAiCursorOverride);
      const btn = document?.getElementById?.("btn-copilot-cursor-toggle");
      if (btn) btn.setAttribute("aria-pressed", hideAiCursorOverride ? "true" : "false");
      return hideAiCursorOverride;
    };
    const cameraFsm = host.__CONSORSOFFICE_COPILOT_CAMERA_FSM__?.createCameraFsm?.({
      onChange: () => {
        syncComposerControls();
      },
    }) || null;
    const canAutoScroll = () => (typeof cameraFsm?.canAutoScroll === "function" ? Boolean(cameraFsm.canAutoScroll()) : true);
    let instantApplyOverride = null;
    const readStoredInstantApply = () => {
      try {
        const key = prefsApi?.FALLBACK_PREFS_KEY || "consorsoffice.copilot.prefs.v1";
        const raw = host.localStorage?.getItem?.(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (typeof parsed?.instantApply === "boolean") return parsed.instantApply;
        }
      } catch {}
      return null;
    };
    const isInstantApply = () => {
      if (instantApplyOverride !== null) return instantApplyOverride;
      const stored = readStoredInstantApply();
      if (stored !== null) return stored;
      return uiPrefsStore ? uiPrefsStore.getInstantApply() : (prefsApi?.DEFAULT_INSTANT_APPLY ?? true);
    };
    const setInstantApply = (next) => {
      instantApplyOverride = Boolean(next);
      void uiPrefsStore?.setInstantApply?.(instantApplyOverride);
      return instantApplyOverride;
    };
    const copilotActions = deps.copilotActions || host.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({ ...deps, onAiEditCommitted, onAiTurnUndone, isInstantApply, canAutoScroll });
    const mcpClient = host.__CONSORSOFFICE_COPILOT_MCP_UI__?.createCopilotMcpClient?.({ invokeIpc, onNotify: (msg) => setStatusFeedback?.(msg) }) || null;
    const mcpUi = host.__CONSORSOFFICE_COPILOT_MCP_UI__?.createCopilotMcpUi?.({ document, invokeIpc, mcpClient, onNotify: (msg) => setStatusFeedback?.(msg) }) || null;
    const skillsStore = host.__CONSORSOFFICE_COPILOT_SKILLS__?.createCopilotSkillsStore?.() || null;
    const editMode = host.__CONSORSOFFICE_COPILOT_EDIT_MODE__, icons = host.__CONSORSOFFICE_ICONS__;
    const compact = host.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__, feedback = host.__CONSORSOFFICE_COPILOT_FEEDBACK__, threadsApi = host.__CONSORSOFFICE_COPILOT_THREADS__;

    const byId = (id) => document.getElementById(id);
    let isOpen = false, preferredMode = "edit", running = false, activeRunToken = 0, activeRequestId = "", activeSmoother = null, regenerating = false;
    let lastModuleForChange = getActiveModule();
    let sharedToolsSyncPromise = null;
    const crossTurnToolCounts = new Map();
    const steeringQueue = [];
    const pushSteeringMessage = (text) => {
      const clean = String(text || "").trim();
      if (!clean || steeringQueue.length >= 8) return false;
      steeringQueue.push(clean);
      return true;
    };
    const consumeSteeringMessage = () => (steeringQueue.length > 0 ? steeringQueue.shift() : "");

    // Engine shared read registry is the single source for read tool definitions; keep the action
    // registry in sync before the first turn uses tool review/calls.
    function syncSharedReadTools() {
      if (sharedToolsSyncPromise) return sharedToolsSyncPromise;
      if (typeof invokeIpc !== "function" || typeof copilotActions.syncSharedReadTools !== "function") {
        return Promise.resolve(0);
      }
      sharedToolsSyncPromise = Promise.resolve()
        .then(() => invokeIpc("run_smart_assistant", JSON.stringify({ action: "copilot_tool_registry" })))
        .then((raw) => {
          const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
          if (!parsed || parsed.status !== "ok" || !Array.isArray(parsed.tools)) return 0;
          return copilotActions.syncSharedReadTools(parsed.tools);
        })
        .catch(() => 0);
      return sharedToolsSyncPromise;
    }
    const isReducedMotion = () => Boolean(document.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    const presenceApi = host.__CONSORSOFFICE_COPILOT_PRESENCE__;
    const presence = presenceApi?.createCopilotPresence?.({ document, win: document.defaultView || host, isReducedMotion }) || null;
    if (presence) {
      presenceApi?.registerActivePresence?.(presence);
      presence.bindCameraFsm?.(cameraFsm, {
        onFollowClick: () => cameraFsm?.clickFollow?.(),
        onDetach: () => cameraFsm?.userInputDetach?.(),
      });
      copilotActions.setPresenceCursorHook?.((cursor) => {
        activeCursorInstance = cursor || null;
        if (cursor) {
          cursor.setHiddenByPref?.(isAiCursorHidden());
          presence.attachCursor(cursor);
        } else {
          presence.detachCursor();
        }
      });
    }
    let pendingAuditEntry = null;
    let stepTickerTimer = null;
    let stepRenderDirty = false;
    const flushThrottledStepRender = () => {
      if (stepTickerTimer !== null) {
        (host.clearTimeout || clearTimeout)(stepTickerTimer);
        stepTickerTimer = null;
      }
      if (!stepRenderDirty) return;
      stepRenderDirty = false;
      const stickToBottom = scrollControl?.isAtBottom ? scrollControl.isAtBottom() : true;
      renderThread({ keepScroll: !stickToBottom });
    };
    const scheduleThrottledStepRender = (label) => {
      presence?.pushTicker?.(label, { completed: false });
      stepRenderDirty = true;
      if (stepTickerTimer !== null) return;
      stepTickerTimer = (host.setTimeout || setTimeout)(() => {
        stepTickerTimer = null;
        if (!stepRenderDirty) return;
        stepRenderDirty = false;
        const stickToBottom = scrollControl?.isAtBottom ? scrollControl.isAtBottom() : true;
        renderThread({ keepScroll: !stickToBottom });
      }, 250);
    };
    const auditBar = host.__CONSORSOFFICE_COPILOT_AUDIT_BAR__?.createFormulaAuditBar?.({
      document,
      win: document.defaultView || host,
      ensureReviewLayer: () => activeCursorInstance?.ensureReviewLayer?.() || host.__CONSORSOFFICE_COPILOT_CURSOR__?.ensureReviewLayer?.(document),
      onAccept: () => {
        if (pendingAuditEntry) void reviewCtrl.reviewHandlers.accept(pendingAuditEntry);
      },
      onCompareSideBySide: () => {
        const msg = pendingAuditEntry;
        if (!msg?.change || msg.change.mod !== "SHEET" || msg.change.state !== "pending") return;
        const compareOps = copilotActions.toSideBySideCompareOps?.(msg.change.operations);
        if (!Array.isArray(compareOps) || compareOps.length === 0) return;
        msg.change.operations = compareOps;
        msg.change.changes = copilotActions.buildChanges("SHEET", compareOps);
        msg.change.fingerprint = copilotActions.fingerprint("SHEET", compareOps);
        void reviewCtrl.reviewHandlers.accept(msg);
      },
      onReject: () => {
        if (pendingAuditEntry) reviewCtrl.reviewHandlers.reject(pendingAuditEntry);
      },
      onResolveConflict: (choice) => {
        if (pendingAuditEntry) void reviewCtrl.resolveConflict?.(pendingAuditEntry, choice);
      },
    }) || null;
    const streamApi = host.__CONSORSOFFICE_COPILOT_STREAM__;
    let turnCounter = 0, historyMenu = null, moreMenu = null, plusMenu = null, modeMenu = null, mentionsCtrl = null, inlineCtrl = null, composerSlashCtrl = null;
    const messages = [];
    const resizerControl = host.__CONSORSOFFICE_COPILOT_THREAD_VIEW__.createResizerControl({
      document, minWidth: MIN_WIDTH, maxWidth: MAX_WIDTH, defaultWidth: DEFAULT_WIDTH,
      onResize: () => { syncHwpCopilotChrome(); host.__CONSORSOFFICE_DOCKED_PANELS__?.syncRightDockOffset?.(document); },
    });

    const modelUi = host.__CONSORSOFFICE_CREATE_COPILOT_MODEL_UI__({
      document, invokeIpc, isRunning: () => running,
      onChanged: () => { syncComposerControls(); threadCtrl?.syncUsageMeter(); },
    });
    const agentLoop = host.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({ invokeIpc, canStreamIpc, streamApi, copilotActions, mcpClient });
    const copilotGhost = host.__CONSORSOFFICE_CREATE_COPILOT_GHOST__?.({
      document, invokeIpc, getActiveModule,
      isModelConfigured: () => modelUi.isConfigured(),
      getProviderPayload: () => modelUi.currentProviderPayload(),
      getFastProviderPayload: () => modelUi.getFastProviderPayload(),
      isPanelBusy: () => running || regenerating, isImeComposing, onAiEditCommitted,
      captureWorkspaceSnapshot: deps.captureWorkspaceSnapshot, commitDeferredUndoSnapshot: deps.commitDeferredUndoSnapshot,
      noteActivity: deps.noteActivity, getWorkspacePanels: deps.getWorkspacePanels,
    }) || null;

    function renderReplyContent(replyEl, text, isError, isStreaming = false) {
      const md = host.__CONSORSOFFICE_COPILOT_MARKDOWN__;
      if (!md?.renderMarkdownInto) {
        replyEl.textContent = text;
        return;
      }
      md.renderMarkdownInto(document, replyEl, text, {
        plainTextOnly: Boolean(isError),
        streaming: Boolean(isStreaming && !isError),
        onNotify: (msg) => setStatusFeedback?.(msg),
        onPageJump: (page) => {
          void copilotActions.locateTarget({ module: "PDF", page, label: page + "쪽" }).then(() => syncSelectionBadge());
        },
      });
    }

    function isStartWindow() {
      const mod = getActiveModule();
      return mod === "START" || byId("app")?.dataset.windowKind === "start";
    }

    function isModuleSupported(mod = getActiveModule()) {
      return !isStartWindow() && SUPPORTED_MODULES.has(mod);
    }

    function effectiveMode(mod = getActiveModule()) {
      return preferredMode;
    }

    let selectionBadgeFrame = 0;

    function syncSelectionBadge(opts) {
      if (!isOpen) return;
      const selRow = byId("copilot-selection-row"), selText = byId("copilot-selection-label");
      if (selRow && selText) {
        const label = isModuleSupported() ? copilotActions.getSelectionLabel(getActiveModule()) : "";
        selRow.hidden = !label;
        if (label && selText.textContent !== label) selText.textContent = label;
      }
      syncCommandRow();
      syncMessageActions();
      inlineCtrl?.syncPagesBadge?.(getActiveModule(), { cached: !opts?.forcePages });
    }

    function scheduleSelectionBadge() {
      if (!isOpen) return;
      if (typeof host.requestAnimationFrame !== "function") { syncSelectionBadge(); return; }
      if (!selectionBadgeFrame) selectionBadgeFrame = host.requestAnimationFrame(() => { selectionBadgeFrame = 0; syncSelectionBadge(); });
    }

    // The selection commands show while a text selection in the document (or slide title or body) can take an edit.
    function syncCommandRow() {
      const row = byId("copilot-command-row");
      if (!row) return;
      const mod = getActiveModule();
      row.hidden = !(
        isOpen && isModuleSupported() && !running && !regenerating && COMMAND_MODULES.has(mod) &&
        effectiveMode(mod) === "edit" && copilotActions.getCommandTarget(mod)
      );
      if (!row.hidden) {
        for (const chip of row.querySelectorAll("[data-doc-only]")) {
          chip.hidden = mod !== "DOC";
        }
      }
    }

    function buildCommandRow() {
      const row = byId("copilot-command-row");
      if (!row) return;
      const chips = SELECTION_COMMANDS.map(({ id, label, docOnly }) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "eo-copilot-chip-btn";
        if (docOnly) chip.dataset.docOnly = "true";
        chip.textContent = label;
        // The selection stays in the document while the chip is pressed.
        chip.addEventListener("mousedown", (ev) => ev.preventDefault());
        chip.addEventListener("click", () => {
          const mod = getActiveModule();
          const target = copilotActions.getCommandTarget(mod);
          if (target) void runTurn({ prompt: label, command: id, target, mode: "edit", mod });
        });
        return chip;
      });
      row.replaceChildren(...chips);
    }

    // Undo and regenerate follow the document: a user edit after the answer turns them off without a redraw.
    function actionDisabled(action, msg) {
      if (!msg) return true;
      if (editMode.REVIEW_ACTIONS.has(action)) return running || regenerating || (action === "discard" && !copilotActions.canUndoTurn(msg.id));
      const undoGone = Boolean(msg.applied) && !msg.undone && !copilotActions.canUndoTurn(msg.id);
      return action === "undo" ? undoGone : undoGone || running || regenerating;
    }

    function syncMessageActions() {
      const threadEl = byId("copilot-thread");
      if (!threadEl) return;
      const buttons = threadEl.querySelectorAll(".eo-copilot-undo-btn, .eo-copilot-chip-btn");
      if (buttons.length > 0) {
        const byTurn = new Map();
        for (let i = 0; i < messages.length; i += 1) byTurn.set(messages[i].id, messages[i]);
        for (const btn of buttons) {
          btn.disabled = actionDisabled(btn.dataset.copilotAction, byTurn.get(btn.dataset.turn));
        }
      }
      threadView.sync(threadEl);
      reviewCtrl.syncOverlayState();
    }

    function syncSendButton() {
      const sendBtn = byId("btn-copilot-send");
      if (!sendBtn) return;
      const inputEl = byId("copilot-input");
      const hasDraft = Boolean(String(inputEl?.value || "").trim());
      sendBtn.disabled = !running && !hasDraft;
      const sendLabel = running ? "중지" : "보내기";
      sendBtn.setAttribute("aria-label", sendLabel);
      sendBtn.setAttribute("title", sendLabel);
      icons.setIcon(document, sendBtn, running ? "stop" : "arrow-up");
    }

    function syncComposerControls(opts) {
      const mod = getActiveModule();
      const modeBtn = byId("btn-copilot-mode");
      const curMode = effectiveMode(mod);

      if (modeBtn) {
        byId("copilot-mode-btn-text").textContent = curMode === "edit" ? "편집" : "질문";
        for (const item of byId("copilot-mode-menu").querySelectorAll("[data-mode-choice]")) {
          item.setAttribute("aria-checked", item.dataset.modeChoice === curMode ? "true" : "false");
        }
        modeBtn.dataset.mode = curMode;
        modeBtn.disabled = running;
        modeBtn.setAttribute("title", curMode === "edit" ? "편집" : "질문");
      }
      modelUi.syncModelButton();
      const ghostBtn = byId("btn-copilot-ghost");
      if (ghostBtn) ghostBtn.hidden = mod !== "DOC" && mod !== "SLIDE";
      syncSendButton();
      const plusBtn = byId("btn-copilot-plus");
      if (plusBtn) plusBtn.disabled = running || !isModuleSupported(mod);
      reviewCtrl.syncOverlayState();
      syncSelectionBadge(opts);
    }

    const mkEl = (tag, cls, txt) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (txt !== undefined) n.textContent = txt;
      return n;
    };

    function renderWelcome() {
      const welcome = byId("copilot-welcome");
      const examplesWrap = byId("copilot-examples");
      const inputEl = byId("copilot-input");
      if (!welcome || !examplesWrap) return;
      const mod = getActiveModule();
      const hasDraft = Boolean(String(inputEl?.value || "").trim());
      const show = messages.length === 0 && !hasDraft && isModuleSupported(mod);
      welcome.hidden = !show;
      if (!show) return;
      const nodes = examplesFor(mod).map((ex) => {
        const btn = mkEl("button", "eo-copilot-example-btn");
        btn.type = "button";
        btn.appendChild(mkEl("span", undefined, ex.label));
        btn.addEventListener("click", () => useExample(ex));
        return btn;
      });
      examplesWrap.replaceChildren(...nodes);
    }

    function examplesFor(mod) {
      const examplesMap = host.__CONSORSOFFICE_COPILOT_SESSION_ANCHOR__?.MODULE_EXAMPLES || {};
      return examplesMap[mod] || examplesMap.DOC || [];
    }

    // 예시 질문은 입력칸에 채울 뿐 보내지 않는다.
    function useExample(ex) {
      const inputEl = byId("copilot-input");
      if (!inputEl) return;
      composerSlashCtrl?.closeMenu?.();
      preferredMode = "edit";
      inputEl.value = ex.prompt;
      autoGrowTextarea(inputEl);
      renderWelcome();
      syncComposerControls();
      panelExtras?.onDraftChanged(messages.at(-1)?.id || "");
      inputEl.focus();
    }

    function buildPlusMenu() {
      host.__CONSORSOFFICE_COPILOT_PLUS_MENU__.buildPlusMenu({
        document, menu: byId("copilot-plus-menu"), examples: examplesFor(getActiveModule()), icons,
        onExample: useExample,
        onAttach: () => { mentionsCtrl?.openFilePicker?.(); byId("copilot-input")?.focus?.(); },
        onMcp: () => mcpUi?.openDialog?.(),
      });
    }

    // 머리글 제목은 첫 질문(한 줄로 줄여서), 대화가 없으면 "새 대화".
    function syncTitle() {
      const titleEl = byId("copilot-title");
      if (!titleEl) return;
      const first = messages.find((m) => m.role === "user");
      const text = first ? first.text.replace(/\s+/g, " ").trim() : "";
      titleEl.textContent = threadsApi?.computeThreadTitle?.(messages) || Array.from(text).slice(0, TITLE_MAX_CHARS).join("") || "새 대화";
      titleEl.title = text;
    }

    function renderThread({ keepScroll = false } = {}) {
      const threadEl = byId("copilot-thread");
      if (!threadEl) return;
      const bodyEl = byId("copilot-body");
      const scrollTop = bodyEl ? bodyEl.scrollTop : 0;
      threadEl.replaceChildren(...messages.map((msg) => threadView.renderTurn(msg)));
      syncTitle();
      renderWelcome();
      if (bodyEl) scrollControl.jumpTo(keepScroll ? scrollTop : bodyEl.scrollHeight || 0);
      scrollControl.sync();
      panelExtras?.refreshRail();
      const editTa = threadEl.querySelector(".eo-copilot-edit-textarea");
      if (editTa) queueMicrotask(() => editTa.focus?.());
    }

    let lastHwpCopilotSync = null;
    function syncHwpCopilotChrome(force = false) {
      const hwp = deps.getHwpHost?.();
      if (!hwp?.setShellContext) return;
      const visible = isModuleSupported() && isOpen;
      const shell = byId("eo-copilot-shell");
      const rawWidth = resizerControl.getWidth ? resizerControl.getWidth() : DEFAULT_WIDTH;
      const vw = Number(host.innerWidth) || 0;
      const cssWidth = vw > 0 ? Math.max(272, Math.min(rawWidth, Math.floor(vw * 0.42))) : rawWidth;
      const measured = visible && shell?.getBoundingClientRect ? Math.round(shell.getBoundingClientRect().width) : 0;
      const inset = visible ? Math.max(0, measured || cssWidth) : 0;
      if (!force && lastHwpCopilotSync && lastHwpCopilotSync.visible === visible && lastHwpCopilotSync.inset === inset) return;
      lastHwpCopilotSync = { visible, inset };
      void hwp.setShellContext({ copilotOpen: visible, copilotInsetRight: inset });
    }

    function syncPanelChrome() {
      const shell = byId("eo-copilot-shell");
      const panel = byId("copilot-panel");
      const topBtn = byId("btn-copilot-toggle");
      const supported = isModuleSupported();
      const visible = supported && isOpen;
      if (!visible) {
        modelUi.closeMenu(false);
        historyMenu?.close();
        moreMenu?.close();
        plusMenu?.close();
        modeMenu?.close();
        mentionsCtrl?.closeMenu?.();
        composerSlashCtrl?.closeMenu?.();
        panelExtras?.hideRail();
        const pagesRow = byId("copilot-pages-row");
        if (pagesRow) pagesRow.hidden = true;
        inlineCtrl?.markPagesLossDirty?.();
      }
      if (shell) shell.hidden = !visible;
      if (panel) panel.hidden = !visible;
      if (topBtn) {
        topBtn.hidden = !supported;
        topBtn.setAttribute("aria-pressed", visible ? "true" : "false");
      }
      resizerControl.apply();
      syncHwpCopilotChrome();
      host.__CONSORSOFFICE_DOCKED_PANELS__?.syncRightDockOffset?.(document);
      renderWelcome();
      syncComposerControls({ forcePages: isOpen });
    }

    function refreshHwpBadgeAsync() {
      if (getActiveModule() === "HWP") {
        void copilotActions.refreshHwpSnapshot?.().then(() => syncSelectionBadge()).catch(() => {});
      }
    }

    function setOpen(nextOpen) {
      if (!isModuleSupported()) return false;
      isOpen = Boolean(nextOpen);
      if (!isOpen) {
        const selRow = byId("copilot-selection-row");
        const cmdRow = byId("copilot-command-row");
        if (selRow) selRow.hidden = true;
        if (cmdRow) cmdRow.hidden = true;
      } else {
        void modelUi.syncSharedState?.();
        void skillsStore?.syncFromShared?.();
        refreshHwpBadgeAsync();
      }
      syncPanelChrome();
      if (isOpen) {
        byId("copilot-input")?.focus?.();
      }
      return isOpen;
    }

    function toggle() {
      if (!isModuleSupported()) return false;
      return setOpen(!isOpen);
    }

    function autoGrowTextarea(textarea) {
      if (!textarea) return;
      // 한 줄에서 시작해 내용만큼 늘고 MAX_INPUT_ROWS줄에서 멈춘다.
      host.__CONSORSOFFICE_COPILOT_COMPOSER_INPUT__.fitTextareaHeight(textarea, { minRows: 1, maxRows: MAX_INPUT_ROWS });
    }

    const anchorApi = host.__CONSORSOFFICE_COPILOT_SESSION_ANCHOR__;
    const sessionAnchor = anchorApi?.createCopilotSessionAnchor?.() || null;
    const usageTracker = anchorApi?.createUsageTracker?.() || null;
    const panelExtras = host.__CONSORSOFFICE_COPILOT_QUEUE__?.createCopilotPanelExtras?.({
      document, invokeIpc, usageTracker, modelUi,
      isRunning: () => running || regenerating,
      getHistoryTail: (n) => buildHistoryPayload(n),
      onAcceptSuggestion: (text) => { const el = byId("copilot-input"); if (!el) return; composerSlashCtrl?.closeMenu?.(); el.value = text; autoGrowTextarea(el); renderWelcome(); syncComposerControls(); el.focus(); },
      onNotify: (t) => setStatusFeedback?.(t),
    }) || null;
    const resetSessionExtras = () => (panelExtras ? panelExtras.resetSession() : usageTracker?.reset());
    const normalizeLocations = (rawList, fallbackMod) => (anchorApi?.normalizeLocations ? anchorApi.normalizeLocations(rawList, fallbackMod) : []);

    function buildHistoryPayload(limit = MAX_HISTORY_ITEMS) {
      if (sessionAnchor?.buildHistoryPayload) return sessionAnchor.buildHistoryPayload(messages, limit);
      return anchorApi?.buildHistoryPayload ? anchorApi.buildHistoryPayload(messages, limit) : [];
    }

    function newRequestId() {
      return "cp-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8) + "-" + turnCounter;
    }

    // Puts the question and a pending answer in the thread and starts the run. `null` when it cannot start (a run is
    // going, or no model is set up: then the settings open and the draft stays).
    function startTurn(request, { clearInput = false } = {}) {
      if (running || regenerating || !isModuleSupported()) return null;
      modelUi.closeMenu(false);
      if (!modelUi.isConfigured()) {
        modelUi.openDialog(undefined, undefined, "전송하기 전에 API 키를 입력하거나 로컬 모델을 선택해 주세요.");
        return null;
      }
      dismissPreview();
      panelExtras?.onTurnStart();
      const mod = request.mod || getActiveModule();
      const mode = request.mode || effectiveMode(mod);
      if (anchorApi?.evictAlignedMessages) {
        anchorApi.evictAlignedMessages(messages, MAX_MESSAGES, 8);
      } else if (messages.length >= MAX_MESSAGES) {
        messages.splice(0, 8);
      }
      const historyLimit = usageTracker
        ? usageTracker.preemptForWindow(messages, modelUi.getContextWindow?.(), MAX_HISTORY_ITEMS)
        : MAX_HISTORY_ITEMS;
      const history = request.command ? [] : buildHistoryPayload(historyLimit);
      const frozenSelection = mod === "SHEET" ? copilotActions.freezeSheetSelection() : null;
      const { selection, context } = copilotActions.extractContext(mod, { target: request.target, frozenSelection });
      const mentions = Array.isArray(request.mentions) ? request.mentions : (clearInput ? (mentionsCtrl?.getMentions?.() || []) : []);
      const attachedImages = Array.isArray(request.images) ? request.images : (clearInput ? (mentionsCtrl?.getImages?.() || []) : []);

      if (clearInput) {
        const inputEl = byId("copilot-input");
        if (inputEl) {
          inputEl.value = "";
          autoGrowTextarea(inputEl);
        }
        mentionsCtrl?.clear?.();
        composerSlashCtrl?.closeMenu?.();
      }
      turnCounter += 1;
      const turnId = "turn-" + turnCounter;
      // 직전 답변의 평가 한 줄. 선택 영역 명령은 이력 없이 따로 묻는 요청이라 붙이지 않는다.
      const feedbackNote = request.command ? "" : request.feedbackNote ?? feedback.feedbackNote(messages.at(-1));
      const startedAt = Date.now();
      messages.push({ id: turnId + "-u", role: "user", text: request.prompt, at: startedAt });
      const assistantEntry = {
        id: turnId,
        role: "assistant",
        at: startedAt,
        startedAt,
        durationMs: 0,
        steps: [],
        stepsOpen: false,
        feedback: null,
        pending: true,
        reply: "",
        reasoning: "",
        updatedInPlace: false,
        applied: false,
        locations: [],
        undone: false,
        error: false,
        request: { prompt: request.prompt, command: request.command || "", target: request.target || null, targetSnapshot: copilotActions.snapshotTarget(mod, request.target), mode, mod, ...(mentions.length > 0 ? { mentions } : {}), ...(attachedImages.length > 0 ? { images: attachedImages } : {}) },
      };
      messages.push(assistantEntry);

      running = true;
      activeRunToken += 1;
      activeRequestId = newRequestId();
      presence?.setState("reading");
      renderThread();
      syncComposerControls();
      return { assistantEntry, turnId, mod, mode, selection, frozenSelection, context, mentions, attachedImages, history, token: activeRunToken, requestId: activeRequestId, request, feedbackNote, allowPiiOnce: Boolean(request.allowPiiOnce) };
    }

    // 답이 끝난(또는 멈춘) 때를 적는다. 머리 접힘 줄의 "N초 동안 작업"과 아래 행의 상대 시간이 이 값을 쓴다.
    function settleTurnClock(entry) {
      entry.at = Date.now();
      entry.durationMs = entry.at - entry.startedAt;
    }

    // 스트림으로 온 글이 늘 때마다 대기 중인 답글을 그 자리에서 고쳐 쓴다(조각마다 스레드를 다시 그리지 않는다).
    function showStreamed(entry, text, token) {
      if (token !== activeRunToken) return;
      const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
      entry.reply = text;
      const node = byId("copilot-thread")?.querySelector(`[data-turn-reply="${entry.id}"]`);
      if (node && (text || !entry.pending)) {
        if (entry.streaming && !entry.error) node.dataset.streaming = "true";
        else delete node.dataset.streaming;
        if (text) node.parentElement?.querySelector?.(".eo-copilot-loading")?.remove();
        renderReplyContent(node, text, entry.error, Boolean(entry.streaming));
        const bodyEl = byId("copilot-body");
        if (bodyEl && stickToBottom) scrollControl.jumpTo(bodyEl.scrollHeight || 0);
        scrollControl.sync();
      } else {
        renderThread({ keepScroll: !stickToBottom });
      }
    }

    // 기존 내용을 고치는 편집 응답은 적용하지 않고 바뀔 곳을 보여 준다. 수락이나 아래에 삽입을 눌러야 적용한다.
    function propose(entry, mod, operations, dryRunReport = null, destructiveApproval = null) {
      const changes = copilotActions.buildChanges(mod, operations);
      const pendingOps = editMode.pendingOperations({ operations, changes });
      const aiBaseRev = deps.getHistoryMutationEpoch?.() ?? 0;
      const activeSheet = mod === "SHEET" ? deps.getActiveSheetName?.() : "";
      const baseValues = mod === "SHEET" ? (() => {
        const snap = Object.create(null);
        const targets = editMode.extractTouchedTargets?.("SHEET", pendingOps, activeSheet);
        for (const [sh, refs] of targets?.sheetRefs?.entries?.() || []) {
          const store = deps.sheetDataStore?.[sh] || {};
          snap[sh] = Object.create(null);
          for (const coord of refs) {
            const cell = store[coord];
            snap[sh][coord] = cell ? String(cell.formula || cell.value || "") : "";
          }
        }
        return snap;
      })() : null;
      entry.change = {
        state: "pending",
        phase: "STAGED_REVIEW",
        mod,
        sheet: activeSheet,
        aiBaseRev,
        baseValues,
        conflictCells: [],
        conflictBlocks: [],
        operations: pendingOps,
        changes,
        fingerprint: copilotActions.fingerprint(mod, pendingOps),
        insertBelow: editMode.canInsertBelow(mod, pendingOps),
        ...(destructiveApproval?.required ? { destructiveApproval, destructiveReasons: destructiveApproval.reasons || [] } : {}),
      };
      if (destructiveApproval?.required) {
        const reasonText = (destructiveApproval.reasons || []).slice(0, 2).join(", ");
        setStatusFeedback?.(reasonText ? `승인 필요: ${reasonText}` : "파괴적 변경 승인이 필요합니다");
      }
      presence?.setState("reviewing");
      cameraFsm?.completeStaging?.({ hasConflict: false });

      // Non-destructive Shadow Diff + 60fps Viewport Sweep + Formula Audit Bar for SHEET / HWP / DOC staged review.
      const totalChanged = Number(dryRunReport?.changedCount)
        || (mod === "SHEET"
          ? pendingOps.reduce((sum, op) => sum + (Array.isArray(op?.cells) ? op.cells.length : 1), 0)
          : ((changes.entries?.length || 0) + (changes.omitted || 0)));
      const warningCells = Array.isArray(dryRunReport?.coercionWarnings) ? dryRunReport.coercionWarnings : [];
      const hasSheetCanvasOverlay = mod === "SHEET" && Boolean(deps.getSheetController?.()?.getCanvasOverlay?.());
      const hasVectorSheetOp = mod === "SHEET" && pendingOps.some((op) => {
        const k = String(op?.op || op?.type || op?.kind || "");
        return k === "sheet.apply_range_formula" || k === "sheet.normalize_column" || k === "sheet.merge_by_schema";
      });
      // Avoid double-rendering DOM `.eo-copilot-cell-diff` boxes on top of Canvas 2D shadow diff:
      // bulk/vector SHEET ops render exclusively via Canvas 2D overlay; small interactive SHEET ops use DOM overlays.
      const useCanvasShadowOnly = hasSheetCanvasOverlay && (hasVectorSheetOp || totalChanged > 40);
      if (!useCanvasShadowOnly) {
        reviewCtrl.showPendingPreview(entry);
      } else {
        copilotActions.clearPreview();
      }

      if (mod === "SHEET" && typeof copilotActions.stageShadowPatch === "function") {
        const patch = copilotActions.stageShadowPatch({
          runId: entry.id,
          aiBaseRev,
          module: "SHEET",
          sheet: activeSheet,
          warningCells,
          totalChanged,
          affectedBounds: dryRunReport?.affectedBounds || null,
          operations: pendingOps,
        });
        if (useCanvasShadowOnly) {
          void copilotActions.showSheetShadowOverlay?.(patch, { reducedMotion: isReducedMotion() });
        }
        const canCompare = pendingOps.some((op) => {
          const k = String(op?.op || op?.type || op?.kind || "");
          return k === "sheet.write" || k === "sheet.apply_range_formula" || k === "sheet.normalize_column";
        });
        pendingAuditEntry = entry;
        auditBar?.show({
          phase: "STAGED_REVIEW",
          formula: patch.formulaSummary || "",
          changedCount: patch.totalChanged,
          unit: "cell",
          warningCount: warningCells.length,
          canCompare,
        });
      } else if (mod === "DOC" || mod === "HWP") {
        const hasTablePatch = pendingOps.some((op) => String(op?.op || op?.type || op?.kind || "") === "doc.table_patch_rows");
        if (hasTablePatch || mod === "HWP") {
          pendingAuditEntry = entry;
          auditBar?.show({
            phase: "STAGED_REVIEW",
            formula: hasTablePatch ? "표 행 패치" : "",
            changedCount: totalChanged,
            unit: hasTablePatch ? "row" : "paragraph",
            warningCount: 0,
            canCompare: false,
          });
        }
        if (mod === "DOC") {
          const editor = byId("doc-editor");
          const container = editor?.parentElement;
          const sweep = copilotActions.getSweepController?.();
          if (container && sweep) {
            void sweep.runDocSweep(container, { top: 0, left: 0, width: container.clientWidth || 640, height: container.clientHeight || 240 }, { reducedMotion: isReducedMotion() });
          }
        }
      }
    }

    // 새 내용만 더하는 응답은 미리보기 없이 문서에 초안으로 바로 넣는다(포인터·타이핑 연출 포함). 유지하거나 버릴 때까지 되돌리기 한 단계로 둔다.
    async function applyDraft(entry, mod, operations, token) {
      const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
      entry.change = { state: "draft", mod, operations };
      presence?.setState("editing");
      renderThread({ keepScroll: !stickToBottom });
      try {
        const res = await copilotActions.applyOperationsAnimated(mod, "edit", operations, entry.id, {
          instantApply: isInstantApply(),
          isCancelled: () => token !== undefined && token !== activeRunToken,
        });
        if (token !== undefined && token !== activeRunToken) return;
        entry.applied = res.applied;
        entry.updatedInPlace = res.applied;
        if (entry.locations.length === 0) entry.locations = res.locations;
        if (!res.applied) entry.change.state = "none";
        if (res.interrupted) setStatusFeedback?.("코파일럿 편집을 중지했습니다");
      } catch (err) {
        if (token !== undefined && token !== activeRunToken) return;
        entry.change.state = "none";
        entry.error = true;
        entry.reply = String(err?.message || "코파일럿 편집을 적용하지 못했습니다.");
      }
    }

    function presentEdit(entry, mod, rawOperations, frozenSelection, token, dryRunReport = null) {
      const operations = copilotActions.normalizeOperations(mod, rawOperations, frozenSelection);
      const liveCtx = {
        mod,
        activeSheet: mod === "SHEET" ? deps.getActiveSheetName?.() : "",
        sheetDataStore: deps.sheetDataStore,
        toolRegistry: copilotActions.getToolRegistry?.() || null,
      };
      const destructiveApproval = typeof editMode.requiresDestructiveApproval === "function"
        ? editMode.requiresDestructiveApproval(operations, liveCtx)
        : { required: false, reasons: [] };
      if (
        !destructiveApproval.required
        && editMode.classifyEditMode(mod, operations, copilotActions.editProbe, liveCtx) === editMode.DRAFT
      ) {
        return applyDraft(entry, mod, operations, token);
      }
      return propose(entry, mod, operations, dryRunReport, destructiveApproval);
    }

    function dismissPreview() {
      for (const msg of messages) editMode.settle(msg.change);
      pendingAuditEntry = null;
      auditBar?.hide();
      copilotActions.discardShadow?.();
      copilotActions.clearPreview();
      cameraFsm?.cancel?.();
      if (!running) void presence?.exit({ immediate: true });
    }

    async function finishTurn(turn) {
      const { assistantEntry, mod, mode, token } = turn;
      let pdfPointing = false;
      const smoother = streamApi?.createSmoothStreamer
        ? streamApi.createSmoothStreamer({
          isReducedMotion,
          isDocumentHidden: () => Boolean(document.hidden),
          minCommitMs: 16,
          onText: (text) => showStreamed(assistantEntry, text, token),
        })
        : null;
      activeSmoother = smoother;
      try {
        let selection = turn.selection;
        let context = turn.context;
        const needsAsyncSheetSummary = mod === "SHEET" && (Number(context?.sheet?.totalCells) || 0) > 512;
        if ((mod === "HWP" || needsAsyncSheetSummary) && copilotActions.extractContextAsync) {
          const fresh = await copilotActions.extractContextAsync(mod, { target: turn.request.target, frozenSelection: turn.frozenSelection });
          if (token !== activeRunToken) return;
          selection = fresh.selection;
          context = fresh.context;
        }
        const aiBaseRev = deps.getHistoryMutationEpoch?.() ?? 0;
        const targetLabel = copilotActions.getSelectionLabel?.(mod) || "";
        cameraFsm?.startRun?.({ aiBaseRev, targetLabel, targetDirection: null });
        const resolved = sessionAnchor
          ? sessionAnchor.resolveTurnPayload({ mod, command: turn.request.command, liveContext: context, liveSelection: selection })
          : { promptCacheKey: undefined, context, contextDelta: null };
        const primaryProvider = modelUi.currentProviderPayload();
        const useFastForCmd = Boolean(turn.request.command && FAST_SELECTION_COMMANDS.has(turn.request.command));
        const fastProvider = useFastForCmd && modelUi.getFastProviderPayload
          ? modelUi.getFastProviderPayload()
          : primaryProvider;
        const canFallbackPrimary = Boolean(
          useFastForCmd && fastProvider?.model && primaryProvider?.model && fastProvider.model !== primaryProvider.model,
        );
        let mcpTools = [];
        if (mcpClient?.requestTools) {
          try {
            mcpTools = await mcpClient.requestTools({ refresh: false });
          } catch {
            mcpTools = [];
          }
          if (token !== activeRunToken) return;
        }
        const visionApi = host.__CONSORSOFFICE_COPILOT_VISION__;
        const visionPlan = typeof visionApi?.planTurnImages === "function"
          ? await visionApi.planTurnImages({ mod, attached: Array.isArray(turn.request?.images) ? turn.request.images : (Array.isArray(turn.attachedImages) ? turn.attachedImages : []), slideDeckState: deps.slideDeckState, slideIndex: deps.getActiveSlideIndex?.(), document, contextPdfText: resolved.context?.pdf?.text, provider: fastProvider })
          : { images: [], notice: "" };
        if (token !== activeRunToken) return;
        const turnImages = Array.isArray(visionPlan.images) ? visionPlan.images : [];
        visionApi?.showNotice?.(document, visionPlan.notice || ""); if (visionPlan.notice) setStatusFeedback?.("이미지 없이 텍스트로만 전달했습니다.");
        const baseReq = {
          action: "copilot_run",
          requestId: turn.requestId,
          promptCacheKey: resolved.promptCacheKey,
          mode,
          module: mod,
          prompt: compact.withFeedbackNote(turn.request.prompt, turn.feedbackNote, MAX_PROMPT_BYTES),
          history: turn.history,
          selection,
          context: resolved.context,
          provider: fastProvider,
        };
        const customInstructions = modelUi.currentInstructions?.() || "";
        const matchedSkills = skillsStore?.resolveForTurn?.({
          module: mod,
          prompt: turn.request.prompt,
          title: document?.title || "",
        }) || { matched: [], prompt: "" };
        const mergedInstructions = [customInstructions, matchedSkills.prompt].filter(Boolean).join("\n");
        if (mergedInstructions) baseReq.instructions = mergedInstructions;
        const allowPiiOnce = Boolean(turn.allowPiiOnce);
        turn.allowPiiOnce = false;
        if (allowPiiOnce) baseReq.allowPiiOnce = true;
        if (resolved.contextDelta) baseReq.contextDelta = resolved.contextDelta;
        if (Array.isArray(turn.mentions) && turn.mentions.length > 0) baseReq.mentions = turn.mentions;
        if (Array.isArray(mcpTools) && mcpTools.length > 0) baseReq.mcpTools = mcpTools;
        if (turnImages.length > 0) baseReq.images = turnImages;
        if (turn.request.command) baseReq.command = turn.request.command;
        await syncSharedReadTools();
        if (token !== activeRunToken) return;
        steeringQueue.length = 0;
        const turnArgs = {
          baseReq,
          frozenSelection: turn.frozenSelection,
          crossTurnToolCounts,
          consumeSteeringMessage,
          newSubRequestId: (stepIdx) => turn.requestId + "-s" + stepIdx,
          isCancelled: () => token !== activeRunToken,
          onStreamText: (text) => {
            if (token !== activeRunToken) return;
            assistantEntry.streaming = Boolean(text);
            if (smoother) smoother.push(text);
            else showStreamed(assistantEntry, text, token);
          },
          onActiveRequestId: (id) => { activeRequestId = id; },
          onToolStep: (label) => {
            if (token !== activeRunToken) return;
            assistantEntry.steps.push(label);
            scheduleThrottledStepRender(label);
          },
          onTickerUpdate: (label, meta) => {
            if (token !== activeRunToken) return;
            presence?.pushTicker?.(label, meta);
          },
          onPresenceState: (nextState) => {
            if (token !== activeRunToken) return;
            presence?.setState(nextState);
          },
        };
        let res;
        try {
          res = await agentLoop.runAgentTurn(turnArgs);
        } catch (err) {
          if (!canFallbackPrimary || token !== activeRunToken) throw err;
          assistantEntry.streaming = false;
          if (smoother) smoother.push("");
          else showStreamed(assistantEntry, "", token);
          res = await agentLoop.runAgentTurn({
            ...turnArgs,
            baseReq: { ...baseReq, requestId: turn.requestId + "-fb", provider: primaryProvider },
          });
        }
        if (!res || token !== activeRunToken) return;
        if (res.imagesDropped && !visionPlan.notice) setStatusFeedback?.("선택한 모델은 이미지 입력을 지원하지 않아 텍스트로만 전달했습니다.");
        if (Array.isArray(res.compactedHistory) && res.compactedHistory.length > 0) {
          sessionAnchor?.setCompactedHistory?.(res.compactedHistory, turn.turnId + "-u");
        }
        if (res.usage && typeof res.usage === "object") {
          const inp = Number(res.usage.inputTokens) || 0;
          const out = Number(res.usage.outputTokens) || 0;
          const ctxTok = Number(res.lastContextTokens);
          assistantEntry.usage = {
            ...res.usage,
            lastContextTokens: Number.isFinite(ctxTok) && ctxTok > 0 ? ctxTok : inp + out,
          };
        } else {
          assistantEntry.usage = null;
        }
        usageTracker?.record(res.usage, res.lastContextTokens);
        const reviewOk = !res?.review || res.review.ok !== false;
        const ops = reviewOk && Array.isArray(res?.operations) ? res.operations : [];
        const explicitLocs = normalizeLocations(res?.locations, mod);
        const finalReply = String(res?.reply || "요청을 처리했습니다.");
        if (smoother && finalReply) {
          assistantEntry.streaming = true;
          await smoother.finish(finalReply);
          if (token !== activeRunToken) return;
        }
        assistantEntry.streaming = false;
        assistantEntry.pending = false;
        assistantEntry.reply = finalReply;
        assistantEntry.reasoning = String(res?.reasoning || "");
        assistantEntry.locations = explicitLocs;
        assistantEntry.piiProtected = Boolean(res?.piiProtected);
        assistantEntry.piiRedactedCount = Number(res?.piiRedactedCount) || 0;
        if (!reviewOk) {
          assistantEntry.error = true;
          assistantEntry.reply = (res.review.issues || []).join("; ") || finalReply;
        }
        if (mod === "PDF" && !isInstantApply() && explicitLocs.some((loc) => Number.isInteger(loc?.page))) {
          pdfPointing = true;
          presence?.setState("reading");
          void Promise.resolve(copilotActions.pointAtPdfPages(explicitLocs)).finally(() => {
            pdfPointing = false;
            if (token === activeRunToken && !running) void presence?.exit();
          });
        }
        if (mode === "edit" && ops.length > 0) await presentEdit(assistantEntry, mod, ops, turn.frozenSelection, token, res?.review?.dryRunReport || null);
        const dropped = Number(res?.droppedOperations) || 0;
        if (dropped > 0) setStatusFeedback?.("형식이 맞지 않는 작업 " + dropped + "개를 건너뛰었습니다");
        else if (res?.truncated) setStatusFeedback?.("출력 토큰 상한으로 응답이 일부 잘렸습니다");
      } catch (err) {
        if (token !== activeRunToken) return;
        smoother?.cancel();
        assistantEntry.streaming = false;
        assistantEntry.pending = false;
        assistantEntry.error = true;
        assistantEntry.reply = String(err?.message || "코파일럿 요청 처리에 실패했습니다.");
      } finally {
        if (activeSmoother === smoother) activeSmoother = null;
        smoother?.cancel();
        flushThrottledStepRender();
        assistantEntry.streaming = false;
        if (token === activeRunToken) {
          const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
          running = false;
          const hasStagedReview = assistantEntry.change?.state === "pending" || assistantEntry.change?.state === "conflict";
          if (!hasStagedReview) {
            cameraFsm?.cancel?.();
            if (!pdfPointing) void presence?.exit();
          }
          settleTurnClock(assistantEntry);
          threadCtrl?.persistCurrent();
          renderThread({ keepScroll: !stickToBottom });
          syncComposerControls({ forcePages: Boolean(assistantEntry.applied) });
          threadCtrl?.syncUsageMeter();
          panelExtras?.onTurnSettled(assistantEntry, (prompt) => void runTurn({ prompt }));
        }
      }
    }

    const scrollControl = host.__CONSORSOFFICE_COPILOT_THREAD_VIEW__.createScrollControl({ document });
    const reviewCtrl = editMode.createChangeReviewController({
      copilotActions, scrollControl, renderThread, syncComposerControls, setStatusFeedback, panelExtras, runTurn,
      isBusy: () => running || regenerating,
      setRunning: (next) => { running = Boolean(next); auditBar?.setBusy?.(running); },
      getActiveRunToken: () => activeRunToken,
      onPresenceState: (s) => presence?.setState(s),
      onPresenceExit: (opts) => void presence?.exit(opts),
      isInstantApply,
      cameraFsm,
      onConflictDetected: (msg, collision) => {
        pendingAuditEntry = msg;
        auditBar?.show({
          phase: "CONFLICT_REVIEW",
          formula: copilotActions.getShadowPatch?.()?.formulaSummary || "",
          changedCount: copilotActions.getShadowPatch?.()?.totalChanged || msg.change?.operations?.length || 0,
          conflictCells: collision?.conflictCells || [],
          conflictCount: (collision?.conflictCells?.length || 0) + (collision?.conflictBlocks?.length || 0),
          unit: msg.change?.mod === "SHEET" ? "cell" : "paragraph",
        });
      },
      onReviewSettled: (msg) => {
        if (pendingAuditEntry === msg) pendingAuditEntry = null;
        auditBar?.hide();
      },
    });

    function undoTurn(msg) {
      void copilotActions.undoLastTurn(msg.id).then((restored) => {
        if (!restored) return;
        msg.undone = true;
        renderThread();
        syncComposerControls({ forcePages: true });
        setStatusFeedback?.("코파일럿 편집을 실행 취소했습니다");
      });
    }

    const threadView = host.__CONSORSOFFICE_COPILOT_THREAD_VIEW__.createThreadView({
      document,
      copilotActions,
      editMode,
      mkEl,
      hooks: {
        actionDisabled,
        review: reviewCtrl.reviewHandlers,
        itemHandlers: (msg) => reviewCtrl.itemHandlersFor(msg),
        regenerate: () => regenerateLast(),
        undo: undoTurn,
        locate: (loc) => void copilotActions.locateTarget(loc).then(() => syncSelectionBadge()),
        renderReply: renderReplyContent,
        isLastTurn: (msg) => messages.at(-1) === msg,
        isBusy: () => running || regenerating,
        isImeComposing,
        resend: (msg) => void runTurn({ prompt: msg.text }),
        resendRawPii: (msg) => {
          const piiMode = modelUi.getEnterprisePolicy?.()?.piiMode;
          if (piiMode === "mandatory" || piiMode === "block_egress") return;
          threadCtrl?.resendRawPii(msg);
        },
        getEnterprisePolicy: () => modelUi.getEnterprisePolicy?.() || null,
        editBranch: (msg, nextPrompt) => threadCtrl?.editAndBranch(msg, nextPrompt),
        notify: (text) => setStatusFeedback?.(text),
        rerender: () => renderThread({ keepScroll: true }),
      },
    });

    const threadCtrl = threadsApi?.createCopilotThreadController?.({
      document, byId, messages, getActiveModule, isModuleSupported,
      isBusy: () => running || regenerating,
      getUsageSnapshot: () => usageTracker?.snapshot?.(),
      getContextWindow: () => modelUi.getContextWindow?.(),
      restoreUsage: (u) => usageTracker?.record?.(u, u.lastContextTokens),
      stopAllRuns: () => { copilotActions.abortPerformance(); stopActiveRun(); dismissPreview(); },
      resetThreadDom: () => { threadView.clearEditing?.(); sessionAnchor?.resetSession(true); resetSessionExtras(); crossTurnToolCounts.clear(); steeringQueue.length = 0; copilotActions.clearUndo(); },
      setRegenerating: (next) => { regenerating = Boolean(next); syncMessageActions(); },
      onAbortRegenUi: () => { syncCommandRow(); syncMessageActions(); },
      snapshotTarget: (mod, target) => copilotActions.snapshotTarget(mod, target),
      clearPreview: () => copilotActions.clearPreview(),
      undoLastTurn: (id) => copilotActions.undoLastTurn(id),
      settleChange: (ch) => editMode.settle(ch),
      resetAnchorAndUsage: () => { sessionAnchor?.resetSession(true); resetSessionExtras(); },
      recordTurnUsage: (u) => usageTracker?.record?.(u, u.lastContextTokens),
      notifyAndRender: (msg) => { if (msg) setStatusFeedback?.(msg); renderThread(); },
      clearComposerInput: () => { const el = byId("copilot-input"); if (el) { el.value = ""; autoGrowTextarea(el); } composerSlashCtrl?.closeMenu?.(); },
      onRestored: () => { renderThread(); syncComposerControls(); },
      dismissPreview,
      ensureModelConfigured: () => { if (modelUi.isConfigured()) return true; modelUi.openDialog(undefined, undefined, "전송하기 전에 API 키를 입력하거나 로컬 모델을 선택해 주세요."); return false; },
      runPrompt: (prompt) => { void runTurn({ prompt }); },
      runRequest: (req) => runTurn(req),
    }) || null;

    function runTurn(request, options) {
      const turn = startTurn(request, options);
      return turn ? finishTurn(turn) : undefined;
    }

    function submitPrompt() {
      const inputEl = byId("copilot-input");
      const prompt = host.__CONSORSOFFICE_COPILOT_TEXT__.clipUtf8Bytes(String(inputEl?.value || "").trim(), MAX_PROMPT_BYTES);
      if (!prompt) return undefined;
      composerSlashCtrl?.closeMenu?.();
      if (running) {
        if (panelExtras?.enqueue(prompt)) {
          if (inputEl) { inputEl.value = ""; autoGrowTextarea(inputEl); }
          renderWelcome();
          syncComposerControls();
        }
        return undefined;
      }
      return runTurn({ prompt }, { clearInput: true });
    }

    function regenerateLast() {
      const last = messages.at(-1);
      const asked = messages.at(-2);
      if (last?.role !== "assistant" || last.pending || !last.request || asked?.role !== "user") return undefined;
      return threadCtrl?.regenerateLast?.(last, asked, feedback.feedbackNote(last));
    }

    function stopActiveRun() {
      if (!running) return;
      panelExtras?.onStop();
      // 연출 중이면 쓰던 부분까지 남기고 멈춘다(요청은 이미 끝났다).
      if (copilotActions.isPerforming()) {
        copilotActions.stopPerformance();
        cameraFsm?.cancel?.();
        return;
      }
      activeSmoother?.cancel();
      activeSmoother = null;
      activeRunToken += 1;
      running = false;
      cameraFsm?.cancel?.();
      void presence?.exit({ immediate: true });
      // The engine closes the model connection; the answer that may still arrive is dropped by the token.
      void Promise.resolve(invokeIpc("run_smart_assistant", JSON.stringify({ action: "copilot_cancel", requestId: activeRequestId }))).catch(() => {});
      const last = messages.at(-1);
      if (last?.pending) {
        last.streaming = false;
        last.pending = false;
        last.reply = "요청을 중지했습니다.";
        settleTurnClock(last);
      }
      renderThread();
      syncComposerControls();
    }

    function bind() {
      modelUi.bind();
      byId("btn-copilot-toggle")?.addEventListener("click", () => toggle());
      byId("btn-copilot-close")?.addEventListener("click", () => setOpen(false));
      const cursorToggleBtn = byId("btn-copilot-cursor-toggle");
      if (cursorToggleBtn) {
        cursorToggleBtn.setAttribute("aria-pressed", isAiCursorHidden() ? "true" : "false");
        cursorToggleBtn.addEventListener("click", () => {
          setAiCursorHidden(!isAiCursorHidden());
        });
      }
      scrollControl.bind();
      const { createPopupMenu } = host.__CONSORSOFFICE_COPILOT_POPUP__;
      // 더보기·+·이력 메뉴는 참조 드롭다운 팝업 값(단추와 4px 간격, `.popover-ui`의 margin-top)이다.
      historyMenu = createPopupMenu({ document, trigger: byId("btn-copilot-history"), menu: byId("copilot-history-menu"), align: "end", gap: 4, onOpen: () => threadCtrl?.renderMenu() });
      moreMenu = createPopupMenu({ document, trigger: byId("btn-copilot-more"), menu: byId("copilot-more-menu"), align: "end", gap: 4 });
      plusMenu = createPopupMenu({ document, trigger: byId("btn-copilot-plus"), menu: byId("copilot-plus-menu"), placement: "up", align: "start", gap: 4, onOpen: buildPlusMenu });
      byId("btn-copilot-new")?.addEventListener("click", () => threadCtrl?.startNew());
      // 모드는 드롭다운에서 고른다(질문=ask, 편집=edit). 실행 중에는 열리지 않는다.
      byId("copilot-mode-menu").addEventListener("click", (ev) => {
        const choice = ev.target?.closest?.("[data-mode-choice]")?.dataset.modeChoice;
        if (!choice || running) return;
        preferredMode = choice;
        syncComposerControls();
      });
      modeMenu = createPopupMenu({ document, trigger: byId("btn-copilot-mode"), menu: byId("copilot-mode-menu"), placement: "up", align: "start" });
      byId("btn-copilot-send")?.addEventListener("click", () => {
        if (running) stopActiveRun();
        else void submitPrompt();
      });
      buildCommandRow();

      const inputEl = byId("copilot-input");
      let inputComposing = false;
      let lastCompEndAt = -Infinity;
      inputEl?.addEventListener("compositionstart", () => { inputComposing = true; });
      inputEl?.addEventListener("compositionend", (ev) => {
        inputComposing = false;
        const ts = Number(ev?.timeStamp);
        if (Number.isFinite(ts)) lastCompEndAt = ts;
      });
      inputEl?.addEventListener("input", () => {
        // 질문은 UTF-8 바이트 상한까지만 받는다(예전 `maxlength`는 글자 수라 한글이 엔진 상한을 넘었다).
        const clipped = host.__CONSORSOFFICE_COPILOT_TEXT__.clipUtf8Bytes(inputEl.value, MAX_PROMPT_BYTES);
        if (clipped !== inputEl.value) inputEl.value = clipped;
        autoGrowTextarea(inputEl);
        renderWelcome();
        syncSendButton();
        panelExtras?.onDraftChanged(messages.at(-1)?.id || "");
      });
      inputEl?.addEventListener("keydown", (ev) => {
        if (composerSlashCtrl?.handleKeydown?.(ev)) return;
        if (mentionsCtrl?.handleKeydown?.(ev)) return;
        if (ev.key === "Enter" && !ev.shiftKey) {
          const ts = Number(ev.timeStamp);
          const withinPostComp = Number.isFinite(ts) && ts - lastCompEndAt >= 0 && ts - lastCompEndAt < 50;
          if (ev.isComposing || ev.keyCode === 229 || inputComposing || withinPostComp || isImeComposing?.()) return;
          ev.preventDefault();
          void submitPrompt();
        }
      });

      const shellEl = byId("eo-copilot-shell");
      for (const evt of ["pointerenter", "focusin"]) {
        shellEl?.addEventListener(evt, () => refreshHwpBadgeAsync());
      }
      const onDocSelectionActivity = (ev) => {
        if (!isOpen) return;
        if (shellEl && ev?.target && shellEl.contains(ev.target)) return;
        scheduleSelectionBadge();
      };
      for (const type of ["focusin", "keyup", "input", "click"]) {
        document.addEventListener(type, onDocSelectionActivity);
      }
      const isEditorFocusTarget = (el) => {
        if (!el || typeof el.closest !== "function") return false;
        if (el.closest("#eo-copilot-shell, #eo-copilot-review-bar-layer")) return false;
        return Boolean(el.closest("#doc-editor, #pane-sheet, #sheet-grid, #slide-canvas, #slide-stage-box, #pane-hwp, #hwp-frame, #pane-base, #pane-board"));
      };
      document.addEventListener("focusin", (ev) => {
        cameraFsm?.setUserFocused?.(isEditorFocusTarget(ev?.target));
      });
      document.addEventListener("focusout", (ev) => {
        cameraFsm?.setUserFocused?.(isEditorFocusTarget(ev?.relatedTarget || null));
      });
      host.addEventListener?.("resize", () => {
        resizerControl.apply();
        modelUi.repositionMenu();
      });
      resizerControl.bind();
      panelExtras?.bind();
      mentionsCtrl = host.__CONSORSOFFICE_COPILOT_MENTIONS__?.createMentionController?.({
        document, textarea: inputEl, menuEl: byId("copilot-mention-menu"), chipRowEl: byId("copilot-mention-row"),
        skipKeydownBind: true, getActiveModule, copilotActions, sheetDataStore: deps.sheetDataStore, slideDeckState: deps.slideDeckState, onNotify: (t) => setStatusFeedback?.(t),
      }) || null;
      mentionsCtrl?.bind?.();
      composerSlashCtrl = host.__CONSORSOFFICE_COPILOT_INLINE__?.createComposerSlashController?.({
        document, textarea: inputEl, menuEl: byId("copilot-composer-slash-menu"),
      }) || null;
      composerSlashCtrl?.bind?.();
      inlineCtrl = host.__CONSORSOFFICE_COPILOT_INLINE__?.createInlineController?.({
        document, getActiveModule, isModuleSupported, isRunning: () => running || regenerating, copilotActions, selectionCommands: SELECTION_COMMANDS,
        isImeComposing, sheetDataStore: deps.sheetDataStore, slideDeckState: deps.slideDeckState,
        onRunRequest: (req) => { if (!isOpen) setOpen(true); void runTurn(req); },
        onOpenPanelOnly: () => setOpen(true),
        onNotify: (t) => setStatusFeedback?.(t),
      }) || null;
      inlineCtrl?.bind?.();
      revisionsPanel = revisionStore && revisionsApi?.createRevisionsPanel?.({
        document, store: revisionStore, isBusy: () => running || regenerating,
        onLocate: (loc) => void copilotActions.locateTarget(loc).then(() => syncSelectionBadge()),
        onNotify: (msg) => setStatusFeedback?.(msg),
      }) || null;
      revisionsPanel?.bind();
      deps.setOnHistoryRecordCommitted?.(
        (record, meta, epochAfter) => {
          if (meta?.actor !== "ai" && meta?.actor !== "revert") {
            revisionStore?.recordHumanEdit({ module: getActiveModule(), record, epochAfter });
            const staged = pendingAuditEntry;
            if (staged?.change?.state === "pending") {
              const touchedRefs = [];
              if (record?.kind === "delta" && Array.isArray(record.sheets)) {
                const deltaApi = host.__CONSORSOFFICE_SHEET_DELTA__;
                for (const shEntry of record.sheets) {
                  const n = Number(shEntry?.delta?.n) || 0;
                  for (let i = 0; i < n && touchedRefs.length < 256; i += 1) {
                    const ref = deltaApi?.refAt?.(shEntry.delta, i);
                    if (ref) touchedRefs.push({ sheet: shEntry.name, coord: ref });
                  }
                }
              }
              reviewCtrl.detectCollision?.(staged, { liveEpoch: epochAfter, touchedRefs });
            }
          }
        },
        (record, epochAfter) => { revisionStore?.retractHumanEdit?.(record, epochAfter); },
      );
      mcpUi?.bind();
      const bindAuditControls = () => {
        const setAuditStatus = (text) => {
          const el = byId("copilot-audit-status");
          if (el) el.textContent = String(text || "");
        };
        byId("btn-copilot-audit-verify")?.addEventListener("click", async () => {
          if (typeof invokeIpc !== "function") return;
          setAuditStatus("검증 중…");
          try {
            const raw = await invokeIpc("run_smart_assistant", JSON.stringify({ action: "copilot_audit_verify" }));
            const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
            const isOk = Boolean(parsed && (parsed.ok === true || (parsed.status === "ok" && parsed.valid !== false)));
            if (isOk) {
              const count = Number(parsed.verifiedEntries ?? parsed.totalEntries ?? parsed.count ?? 0);
              const rotated = Number(parsed.rotatedFiles || 0);
              const msg = rotated > 0 ? `무결성 정상 (${count}건, 아카이브 ${rotated}개)` : `무결성 정상 (${count}건)`;
              setAuditStatus(msg);
              setStatusFeedback?.(msg);
            } else {
              const brokenAt = parsed?.brokenAtLine ?? parsed?.brokenAt ?? parsed?.firstBadLine ?? "?";
              const msg = String(parsed?.error || parsed?.message || `무결성 오류 (#${brokenAt})`);
              setAuditStatus(msg);
              setStatusFeedback?.(msg);
            }
          } catch (err) {
            const msg = String(err?.message || "감사 로그 검증에 실패했습니다.");
            setAuditStatus(msg);
            setStatusFeedback?.(msg);
          }
        });
        byId("btn-copilot-audit-export")?.addEventListener("click", async () => {
          if (typeof invokeIpc !== "function") return;
          setAuditStatus("내보내는 중…");
          try {
            const raw = await invokeIpc("run_smart_assistant", JSON.stringify({ action: "copilot_audit_export", maxBytes: 524288 }));
            const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
            if (!parsed || parsed.ok === false || parsed.status === "error") {
              throw new Error(String(parsed?.error || parsed?.message || "감사 로그를 내보내지 못했습니다."));
            }
            const text = typeof parsed.content === "string"
              ? parsed.content
              : (typeof parsed.jsonl === "string" ? parsed.jsonl : JSON.stringify(parsed.entries ?? parsed, null, 2));
            const clipboard = document.defaultView?.navigator?.clipboard;
            if (clipboard?.writeText) await clipboard.writeText(text);
            const count = Number.isInteger(parsed.entryCount)
              ? parsed.entryCount
              : (Array.isArray(parsed.entries)
                ? parsed.entries.length
                : (text.trim() ? text.trim().split("\n").length : Number(parsed.count || 0)));
            const msg = parsed.truncated === true
              ? `내보내기 완료 (${count}건, 일부 절단)`
              : `내보내기 완료 (${count}건)`;
            setAuditStatus(msg);
            setStatusFeedback?.(msg);
          } catch (err) {
            const msg = String(err?.message || "감사 로그 내보내기에 실패했습니다.");
            setAuditStatus(msg);
            setStatusFeedback?.(msg);
          }
        });
      };
      const lazyDialogs = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazyDialogs?.onHydrate) lazyDialogs.onHydrate("copilot-model-dialog", bindAuditControls, document);
      else bindAuditControls();
      copilotGhost?.bind?.();
      const ghostBtn = byId("btn-copilot-ghost");
      if (ghostBtn && copilotGhost) {
        const syncGhostBtn = () => {
          const on = copilotGhost.isEnabled();
          ghostBtn.setAttribute("aria-pressed", on ? "true" : "false");
          ghostBtn.setAttribute("aria-checked", on ? "true" : "false");
        };
        syncGhostBtn();
        ghostBtn.addEventListener("click", () => {
          copilotGhost.setEnabled(!copilotGhost.isEnabled());
          syncGhostBtn();
        });
      }
      const hwpHost = deps.getHwpHost?.();
      hwpHost?.onChromeInsets?.(({ top, bottom }) => {
        const appEl = byId("app");
        if (!appEl) return;
        appEl.style.setProperty("--hwp-copilot-top", `${top}px`);
        appEl.style.setProperty("--hwp-copilot-bottom", `${bottom}px`);
      });
      hwpHost?.onStatus?.((status) => {
        if (status === "ready") syncHwpCopilotChrome(true);
      });
      syncPanelChrome();
    }

    function dismissTransientUi() {
      dismissPreview();
      copilotGhost?.dismiss?.();
      inlineCtrl?.dismissAll?.();
      mentionsCtrl?.clear?.();
      composerSlashCtrl?.closeMenu?.();
    }

    return {
      bind, toggle, setOpen,
      openInlineEdit: (opts) => inlineCtrl?.openInline?.(opts) || false,
      onDocumentOpened: () => {
        lastModuleForChange = getActiveModule();
        dismissTransientUi();
        sessionAnchor?.resetSession(true);
        resetSessionExtras();
        crossTurnToolCounts.clear();
        steeringQueue.length = 0;
        revisionStore?.reset();
        revisionsPanel?.setOpen(false);
        threadCtrl?.syncUsageMeter();
        syncPanelChrome();
      },
      onModuleChanged: (source = "user") => {
        // An internal snapshot rollback is not a user module switch, so it must not settle the draft under review.
        if (source === "internal-rollback") return;
        const mod = getActiveModule();
        const moduleChanged = mod !== lastModuleForChange;
        lastModuleForChange = mod;
        if (moduleChanged) { dismissTransientUi(); resetSessionExtras(); }
        sessionAnchor?.syncActiveModule(mod);
        threadCtrl?.syncUsageMeter();
        if (mod === "HWP") void copilotActions.refreshHwpSnapshot?.().then(() => syncSelectionBadge()).catch(() => {});
        syncPanelChrome();
      },
      syncSelection: () => syncSelectionBadge(),
      isPerforming: () => copilotActions.isPerforming(),
      whenIdle: () => copilotActions.whenIdle(),
      getPresenceState: () => presence?.getState?.() || "idle",
      getToolRegistry: () => copilotActions.getToolRegistry?.() || null,
      getSessionUsage: () => usageTracker?.snapshot?.() || null,
      getInstantApply: isInstantApply,
      setInstantApply,
      getHideAiCursor: isAiCursorHidden,
      setHideAiCursor: setAiCursorHidden,
      getCameraFsm: () => cameraFsm,
      getAuditBar: () => auditBar,
      steerRun: pushSteeringMessage,
      skills: skillsStore,
      mcpClient,
      revisions: revisionStore, mcp: mcpUi, ghost: copilotGhost,
    };
  }

  host.__CONSORSOFFICE_CREATE_COPILOT_UI__ = createCopilotUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
