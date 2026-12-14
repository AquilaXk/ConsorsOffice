// EasyOffice 코파일럿 우측 패널 컨트롤러(폭 리사이저·대화 스레드·모드 선택기·실행 루프·연출기 오케스트레이션) (PD-253, PD-388).

(function (host) {
  "use strict";

  const SUPPORTED_MODULES = new Set(["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"]);
  // Only PDF is ask-only (the engine strips write operations there).
  const ASK_ONLY_MODULES = new Set(["PDF"]);
  const MIN_WIDTH = 280;
  const MAX_WIDTH = 520;
  const DEFAULT_WIDTH = 320;
  const MAX_MESSAGES = 64;
  const MAX_HISTORY_ITEMS = 16;
  // 엔진이 받는 질문의 상한(UTF-8 바이트). 글자 수가 아니라 바이트로 맞춘다(`copilot-text.js` `clipUtf8Bytes`).
  const MAX_PROMPT_BYTES = 16384;

  // The selection commands (the engine writes the instruction for each id, `copilot/prompt.rs`).
  const SELECTION_COMMANDS = Object.freeze([
    { id: "rewrite", label: "다시 쓰기" },
    { id: "summarize", label: "요약" },
    { id: "shorten", label: "더 짧게" },
    { id: "lengthen", label: "더 길게" },
    { id: "fix_spelling", label: "맞춤법 수정" },
    { id: "translate", label: "번역" },
    { id: "visualize_table", label: "표로 시각화", docOnly: true },
  ]);
  const COMMAND_MODULES = new Set(["DOC", "HWP", "SLIDE"]);
  const FAST_SELECTION_COMMANDS = new Set(["fix_spelling", "shorten", "translate"]);
  const TITLE_MAX_CHARS = 40;
  const MAX_INPUT_ROWS = 5;

  function createCopilotUi(deps) {
    const {
      document,
      invokeIpc,
      canStreamIpc,
      getActiveModule,
      isImeComposing,
      setStatusFeedback,
    } = deps;
    const copilotActions = deps.copilotActions || host.__EASYOFFICE_CREATE_COPILOT_ACTIONS__(deps);
    const editMode = host.__EASYOFFICE_COPILOT_EDIT_MODE__;
    const icons = host.__EASYOFFICE_ICONS__;
    const compact = host.__EASYOFFICE_COPILOT_CONTEXT_COMPACT__;
    const feedback = host.__EASYOFFICE_COPILOT_FEEDBACK__;

    const byId = (id) => document.getElementById(id);
    let isOpen = false;
    let preferredMode = "edit";
    let running = false;
    let activeRunToken = 0;
    let activeRequestId = "";
    let activeSmoother = null;
    let regenerating = false;
    const isReducedMotion = () => Boolean(document.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    const streamApi = host.__EASYOFFICE_COPILOT_STREAM__;
    let turnCounter = 0;
    let moreMenu = null;
    let plusMenu = null;
    let modeMenu = null;
    const messages = [];
    const resizerControl = host.__EASYOFFICE_COPILOT_THREAD_VIEW__.createResizerControl({
      document, minWidth: MIN_WIDTH, maxWidth: MAX_WIDTH, defaultWidth: DEFAULT_WIDTH,
      onResize: () => syncHwpCopilotChrome(),
    });

    const modelUi = host.__EASYOFFICE_CREATE_COPILOT_MODEL_UI__({
      document,
      invokeIpc,
      isRunning: () => running,
      onChanged: () => syncComposerControls(),
    });
    const agentLoop = host.__EASYOFFICE_CREATE_COPILOT_AGENT_LOOP__({
      invokeIpc,
      canStreamIpc,
      streamApi,
      copilotActions,
    });
    const copilotGhost = host.__EASYOFFICE_CREATE_COPILOT_GHOST__?.({
      document,
      invokeIpc,
      getActiveModule,
      isModelConfigured: () => modelUi.isConfigured(),
      getProviderPayload: () => modelUi.currentProviderPayload(),
      getFastProviderPayload: () => modelUi.getFastProviderPayload(),
      isPanelBusy: () => running || regenerating,
      isImeComposing,
      captureWorkspaceSnapshot: deps.captureWorkspaceSnapshot,
      commitDeferredUndoSnapshot: deps.commitDeferredUndoSnapshot,
      noteActivity: deps.noteActivity,
      getWorkspacePanels: deps.getWorkspacePanels,
    }) || null;

    function renderReplyContent(replyEl, text, isError) {
      const md = host.__EASYOFFICE_COPILOT_MARKDOWN__;
      if (!md?.renderMarkdownInto) {
        replyEl.textContent = text;
        return;
      }
      md.renderMarkdownInto(document, replyEl, text, {
        plainTextOnly: Boolean(isError),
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
      return ASK_ONLY_MODULES.has(mod) ? "ask" : preferredMode;
    }

    function syncSelectionBadge() {
      const selRow = byId("copilot-selection-row");
      const selText = byId("copilot-selection-label");
      if (selRow && selText) {
        if (!isOpen || !isModuleSupported()) {
          selRow.hidden = true;
        } else {
          const label = copilotActions.getSelectionLabel(getActiveModule());
          selRow.hidden = !label;
          if (label) selText.textContent = label;
        }
      }
      syncCommandRow();
      syncMessageActions();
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
      for (const className of ["eo-copilot-undo-btn", "eo-copilot-chip-btn"]) {
        for (const btn of threadEl.querySelectorAll("." + className)) {
          const msg = messages.find((m) => m.id === btn.dataset.turn);
          btn.disabled = actionDisabled(btn.dataset.copilotAction, msg);
        }
      }
      threadView.sync(threadEl);
    }

    function syncComposerControls() {
      const mod = getActiveModule();
      const modeBtn = byId("btn-copilot-mode");
      const sendBtn = byId("btn-copilot-send");
      const inputEl = byId("copilot-input");
      const curMode = effectiveMode(mod);

      if (modeBtn) {
        byId("copilot-mode-btn-text").textContent = curMode === "edit" ? "편집" : "질문";
        for (const item of byId("copilot-mode-menu").querySelectorAll("[data-mode-choice]")) {
          item.setAttribute("aria-checked", item.dataset.modeChoice === curMode ? "true" : "false");
        }
        modeBtn.dataset.mode = curMode;
        modeBtn.disabled = running || ASK_ONLY_MODULES.has(mod);
        modeBtn.setAttribute("title", curMode === "edit" ? "현재 문서를 직접 편집" : "읽기 전용 질문");
      }
      modelUi.syncModelButton();
      const ghostBtn = byId("btn-copilot-ghost");
      if (ghostBtn) ghostBtn.hidden = mod !== "DOC";
      if (sendBtn) {
        const hasDraft = Boolean(String(inputEl?.value || "").trim());
        sendBtn.disabled = !running && !hasDraft;
        const sendLabel = running ? "중지" : "보내기";
        sendBtn.setAttribute("aria-label", sendLabel);
        sendBtn.setAttribute("title", sendLabel);
        icons.setIcon(document, sendBtn, running ? "stop" : "arrow-up");
      }
      const plusBtn = byId("btn-copilot-plus");
      if (plusBtn) plusBtn.disabled = running || !isModuleSupported(mod);
      syncSelectionBadge();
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
      const examplesMap = host.__EASYOFFICE_COPILOT_SESSION_ANCHOR__?.MODULE_EXAMPLES || {};
      return examplesMap[mod] || examplesMap.DOC || [];
    }

    // 예시 질문은 입력칸에 채울 뿐 보내지 않는다.
    function useExample(ex) {
      const inputEl = byId("copilot-input");
      if (!inputEl) return;
      preferredMode = ASK_ONLY_MODULES.has(getActiveModule()) ? "ask" : "edit";
      inputEl.value = ex.prompt;
      autoGrowTextarea(inputEl);
      renderWelcome();
      syncComposerControls();
      panelExtras?.onDraftChanged(messages.at(-1)?.id || "");
      inputEl.focus();
    }

    function buildPlusMenu() {
      const menu = byId("copilot-plus-menu");
      const items = examplesFor(getActiveModule()).map((ex) => {
        const btn = mkEl("button", "eo-copilot-popup-item");
        btn.type = "button";
        btn.setAttribute("role", "menuitem");
        const icon = mkEl("span", "eo-copilot-popup-icon");
        icon.setAttribute("aria-hidden", "true");
        icons.setIcon(document, icon, "message-square");
        btn.appendChild(icon);
        btn.appendChild(mkEl("span", undefined, ex.label));
        btn.addEventListener("click", () => useExample(ex));
        return btn;
      });
      menu.replaceChildren(...items);
    }

    // 머리글 제목은 첫 질문(한 줄로 줄여서), 대화가 없으면 "새 대화".
    function syncTitle() {
      const titleEl = byId("copilot-title");
      if (!titleEl) return;
      const first = messages.find((m) => m.role === "user");
      const text = first ? first.text.replace(/\s+/g, " ").trim() : "";
      titleEl.textContent = Array.from(text).slice(0, TITLE_MAX_CHARS).join("") || "새 대화";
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
        moreMenu?.close();
        plusMenu?.close();
        modeMenu?.close();
        panelExtras?.hideRail();
      }
      if (shell) shell.hidden = !visible;
      if (panel) panel.hidden = !visible;
      if (topBtn) {
        topBtn.hidden = !supported;
        topBtn.setAttribute("aria-pressed", visible ? "true" : "false");
      }
      resizerControl.apply();
      syncHwpCopilotChrome();
      renderWelcome();
      syncComposerControls();
    }

    function refreshHwpBadgeAsync() {
      if (getActiveModule() === "HWP") {
        void copilotActions.refreshHwpSnapshot?.().then(() => syncSelectionBadge()).catch(() => {});
      }
    }

    function setOpen(nextOpen) {
      if (!isModuleSupported()) return false;
      isOpen = Boolean(nextOpen);
      if (isOpen) refreshHwpBadgeAsync();
      syncPanelChrome();
      if (isOpen) byId("copilot-input")?.focus?.();
      return isOpen;
    }

    function toggle() {
      if (!isModuleSupported()) return false;
      return setOpen(!isOpen);
    }

    function autoGrowTextarea(textarea) {
      if (!textarea) return;
      // 한 줄에서 시작해 내용만큼 늘고 MAX_INPUT_ROWS줄에서 멈춘다.
      host.__EASYOFFICE_COPILOT_COMPOSER_INPUT__.fitTextareaHeight(textarea, { minRows: 1, maxRows: MAX_INPUT_ROWS });
    }

    const anchorApi = host.__EASYOFFICE_COPILOT_SESSION_ANCHOR__;
    const sessionAnchor = anchorApi?.createCopilotSessionAnchor?.() || null;
    const usageTracker = anchorApi?.createUsageTracker?.() || null;
    const panelExtras = host.__EASYOFFICE_COPILOT_QUEUE__?.createCopilotPanelExtras?.({
      document, invokeIpc, usageTracker, modelUi,
      isRunning: () => running || regenerating,
      getHistoryTail: (n) => buildHistoryPayload(n),
      onAcceptSuggestion: (text) => { const el = byId("copilot-input"); if (!el) return; el.value = text; autoGrowTextarea(el); renderWelcome(); syncComposerControls(); el.focus(); },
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

      if (clearInput) {
        const inputEl = byId("copilot-input");
        if (inputEl) {
          inputEl.value = "";
          autoGrowTextarea(inputEl);
        }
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
        request: { prompt: request.prompt, command: request.command || "", target: request.target || null, targetSnapshot: copilotActions.snapshotTarget(mod, request.target), mode, mod },
      };
      messages.push(assistantEntry);

      running = true;
      activeRunToken += 1;
      activeRequestId = newRequestId();
      renderThread();
      syncComposerControls();
      return { assistantEntry, turnId, mod, mode, selection, frozenSelection, context, history, token: activeRunToken, requestId: activeRequestId, request, feedbackNote };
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
        renderReplyContent(node, text, entry.error);
        const bodyEl = byId("copilot-body");
        if (bodyEl && stickToBottom) scrollControl.jumpTo(bodyEl.scrollHeight || 0);
        scrollControl.sync();
      } else {
        renderThread({ keepScroll: !stickToBottom });
      }
    }

    // 기존 내용을 고치는 편집 응답은 적용하지 않고 바뀔 곳을 보여 준다. 바꾸기나 아래에 삽입을 눌러야 적용한다.
    function propose(entry, mod, operations) {
      const changes = copilotActions.buildChanges(mod, operations);
      entry.change = { state: "pending", mod, operations, changes, fingerprint: copilotActions.fingerprint(mod, operations), insertBelow: editMode.canInsertBelow(mod, operations) };
      if (mod === "DOC") copilotActions.showDocPreview(changes);
    }

    // 새 내용만 더하는 응답은 미리보기 없이 문서에 초안으로 바로 넣는다(포인터·타이핑 연출 포함). 유지하거나 버릴 때까지 되돌리기 한 단계로 둔다.
    async function applyDraft(entry, mod, operations) {
      const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
      entry.change = { state: "draft", mod, operations };
      renderThread({ keepScroll: !stickToBottom });
      try {
        const res = await copilotActions.applyOperationsAnimated(mod, "edit", operations, entry.id);
        entry.applied = res.applied;
        entry.updatedInPlace = res.applied;
        if (entry.locations.length === 0) entry.locations = res.locations;
        if (!res.applied) entry.change.state = "none";
        if (res.interrupted) setStatusFeedback?.("코파일럿 편집을 중지했습니다");
      } catch (err) {
        entry.change.state = "none";
        entry.error = true;
        entry.reply = String(err?.message || "코파일럿 편집을 적용하지 못했습니다.");
      }
    }

    function presentEdit(entry, mod, rawOperations, frozenSelection) {
      const operations = copilotActions.normalizeOperations(mod, rawOperations, frozenSelection);
      if (editMode.classifyEditMode(mod, operations, copilotActions.editProbe) === editMode.DRAFT) return applyDraft(entry, mod, operations);
      return propose(entry, mod, operations);
    }

    function dismissPreview() {
      for (const msg of messages) editMode.settle(msg.change);
      copilotActions.clearPreview();
    }

    async function finishTurn(turn) {
      const { assistantEntry, mod, mode, token } = turn;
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
        if (mod === "HWP" && copilotActions.extractContextAsync) {
          const fresh = await copilotActions.extractContextAsync(mod, { target: turn.request.target });
          if (token !== activeRunToken) return;
          selection = fresh.selection;
          context = fresh.context;
        }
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
        if (resolved.contextDelta) baseReq.contextDelta = resolved.contextDelta;
        if (turn.request.command) baseReq.command = turn.request.command;
        const turnArgs = {
          baseReq,
          frozenSelection: turn.frozenSelection,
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
            const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
            assistantEntry.steps.push(label);
            renderThread({ keepScroll: !stickToBottom });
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
        if (Array.isArray(res.compactedHistory) && res.compactedHistory.length > 0) {
          sessionAnchor?.setCompactedHistory?.(res.compactedHistory, turn.turnId + "-u");
        }
        usageTracker?.record(res.usage, res.lastContextTokens);
        const ops = Array.isArray(res?.operations) ? res.operations : [];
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
        if (mod === "PDF") void copilotActions.pointAtPdfPages(explicitLocs);
        if (mode === "edit" && ops.length > 0) await presentEdit(assistantEntry, mod, ops, turn.frozenSelection);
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
        assistantEntry.streaming = false;
        if (token === activeRunToken) {
          const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
          running = false;
          settleTurnClock(assistantEntry);
          renderThread({ keepScroll: !stickToBottom });
          syncComposerControls();
          panelExtras?.onTurnSettled(assistantEntry, (prompt) => void runTurn({ prompt }));
        }
      }
    }

    // 바꾸기·아래에 삽입 (참조 구현: udecode/plate MIT `acceptAIChat.ts` / `acceptAISuggestions.ts`):
    // 이미 미리보기(인라인 diff·변경 카드)로 확인한 제안은 지웠다가 커서로 다시 타이핑하지 않고
    // 지문 검증 후 미리보기 해제와 동시에 단일 Undo 배치(`applyOperations`)로 그 자리에서 즉시 확정한다.
    async function acceptChange(msg, { below = false } = {}) {
      const change = msg?.change;
      if (!change || change.state !== "pending" || running || regenerating) return;
      const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
      const token = activeRunToken;
      running = true;
      syncComposerControls();
      let shouldDrain = false;
      try {
        const freshOk = copilotActions.verifyFingerprintAsync
          ? await copilotActions.verifyFingerprintAsync(change.mod, change.operations, change.fingerprint)
          : copilotActions.fingerprint(change.mod, change.operations) === change.fingerprint;
        if (token !== activeRunToken || change.state !== "pending") return;
        if (!freshOk) {
          copilotActions.clearPreview();
          change.state = "stale";
          setStatusFeedback?.("문서가 바뀌어 적용할 수 없습니다");
          panelExtras?.clearQueue?.();
          return;
        }
        copilotActions.clearPreview();
        const opsToApply = below
          ? copilotActions.insertBelowOperations(change.mod, change.operations)
          : change.operations;
        const appliedRes = await copilotActions.applyOperations(change.mod, "edit", opsToApply, msg.id);
        change.state = "accepted";
        msg.applied = appliedRes.applied;
        msg.updatedInPlace = appliedRes.applied;
        if (msg.locations.length === 0) msg.locations = appliedRes.locations;
        if (appliedRes.interrupted) setStatusFeedback?.("코파일럿 편집을 중지했습니다");
        shouldDrain = !appliedRes.interrupted;
      } catch (err) {
        copilotActions.clearPreview();
        if (change.state === "pending") change.state = "none";
        msg.error = true;
        msg.reply = String(err?.message || "코파일럿 편집을 적용하지 못했습니다.");
      } finally {
        if (token === activeRunToken) {
          running = false;
          renderThread({ keepScroll: !stickToBottom });
          syncComposerControls();
          if (shouldDrain && !msg.error) panelExtras?.drainQueued((prompt) => void runTurn({ prompt }));
          else if (msg.error) panelExtras?.clearQueue?.();
        }
      }
    }

    function rejectChange(msg) {
      if (msg?.change?.state !== "pending" || running || regenerating) return;
      msg.change.state = "rejected";
      copilotActions.clearPreview();
      renderThread();
      panelExtras?.drainQueued((prompt) => void runTurn({ prompt }));
    }

    // 유지: 초안을 문서에 두고 결정을 닫는다(이어서 실행 취소 칩이 남는다).
    function keepDraft(msg) {
      if (msg?.change?.state !== "draft" || running || regenerating) return;
      msg.change.state = "kept";
      renderThread();
    }

    // 버리기(초안): 넣은 것을 되돌린다. 그 사이 문서를 고쳤으면 되돌릴 수 없다.
    async function discardDraft(msg) {
      if (msg?.change?.state !== "draft" || running || regenerating) return;
      if (!(await copilotActions.undoLastTurn(msg.id))) {
        setStatusFeedback?.("문서가 바뀌어 초안을 버릴 수 없습니다");
        renderThread();
        return;
      }
      msg.undone = true;
      msg.change.state = "discarded";
      renderThread();
    }

    const reviewHandlers = {
      accept: acceptChange,
      "insert-below": (msg) => acceptChange(msg, { below: true }),
      reject: rejectChange,
      keep: keepDraft,
      discard: discardDraft,
    };

    function undoTurn(msg) {
      void copilotActions.undoLastTurn(msg.id).then((restored) => {
        if (!restored) return;
        msg.undone = true;
        renderThread();
        setStatusFeedback?.("코파일럿 편집을 실행 취소했습니다");
      });
    }

    const scrollControl = host.__EASYOFFICE_COPILOT_THREAD_VIEW__.createScrollControl({ document });
    const threadView = host.__EASYOFFICE_COPILOT_THREAD_VIEW__.createThreadView({
      document,
      copilotActions,
      editMode,
      mkEl,
      hooks: {
        actionDisabled,
        review: reviewHandlers,
        regenerate: () => regenerateLast(),
        undo: undoTurn,
        locate: (loc) => void copilotActions.locateTarget(loc).then(() => syncSelectionBadge()),
        renderReply: renderReplyContent,
        isLastTurn: (msg) => messages.at(-1) === msg,
        isBusy: () => running || regenerating,
        resend: (msg) => void runTurn({ prompt: msg.text }),
        notify: (text) => setStatusFeedback?.(text),
        rerender: () => renderThread({ keepScroll: true }),
      },
    });

    function runTurn(request, options) {
      const turn = startTurn(request, options);
      return turn ? finishTurn(turn) : undefined;
    }

    function submitPrompt() {
      const inputEl = byId("copilot-input");
      const prompt = host.__EASYOFFICE_COPILOT_TEXT__.clipUtf8Bytes(String(inputEl?.value || "").trim(), MAX_PROMPT_BYTES);
      if (!prompt) return undefined;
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

    // 재생성 상태 파이프라인: 사전 검증 -> 미적용 대상 무결성 확인 -> 편집 롤백/정산 -> 재확인·동시성 검증 후 재전송.
    async function regenerateLast() {
      if (running || regenerating) return;
      const last = messages.at(-1);
      const asked = messages.at(-2);
      if (last?.role !== "assistant" || last.pending || !last.request || asked?.role !== "user") return;
      if (!isModuleSupported(last.request.mod ?? getActiveModule())) return;
      if (!modelUi.isConfigured()) {
        modelUi.openDialog(undefined, undefined, "전송하기 전에 API 키를 입력하거나 로컬 모델을 선택해 주세요.");
        return;
      }
      const req = last.request;
      const feedbackNote = feedback.feedbackNote(last);
      const isTargetIntact = () => !req.target || copilotActions.snapshotTarget(req.mod, req.target) === req.targetSnapshot;
      const abortWithFeedback = (msg) => { if (msg) setStatusFeedback?.(msg); renderThread(); };
      regenerating = true;
      syncMessageActions();
      let dispatchReq = null;
      try {
        if (last.applied && !last.undone) {
          if (last.change?.state === "pending") copilotActions.clearPreview();
          if (!(await copilotActions.undoLastTurn(last.id))) { renderThread(); return; }
          last.undone = true;
          editMode.settle(last.change);
          if (!isTargetIntact()) { abortWithFeedback("선택한 내용이 바뀌어 다시 생성할 수 없습니다"); return; }
        } else {
          if (!isTargetIntact()) { abortWithFeedback("선택한 내용이 바뀌어 다시 생성할 수 없습니다"); return; }
          if (last.change?.state === "pending") copilotActions.clearPreview();
          editMode.settle(last.change);
        }
        if (messages.at(-1) !== last || messages.at(-2) !== asked) { renderThread(); return; }
        messages.splice(-2, 2);
        dispatchReq = { ...req, feedbackNote };
      } finally {
        regenerating = false;
        if (!dispatchReq) { syncCommandRow(); syncMessageActions(); }
      }
      if (dispatchReq) await runTurn(dispatchReq);
    }

    function stopActiveRun() {
      if (!running) return;
      panelExtras?.onStop();
      // 연출 중이면 쓰던 부분까지 남기고 멈춘다(요청은 이미 끝났다).
      if (copilotActions.isPerforming()) {
        copilotActions.stopPerformance();
        return;
      }
      activeSmoother?.cancel();
      activeSmoother = null;
      activeRunToken += 1;
      running = false;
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
      scrollControl.bind();
      const { createPopupMenu } = host.__EASYOFFICE_COPILOT_POPUP__;
      // 더보기·+ 메뉴는 참조 드롭다운 팝업 값(단추와 4px 간격, `.popover-ui`의 margin-top)이다.
      moreMenu = createPopupMenu({ document, trigger: byId("btn-copilot-more"), menu: byId("copilot-more-menu"), align: "end", gap: 4 });
      plusMenu = createPopupMenu({ document, trigger: byId("btn-copilot-plus"), menu: byId("copilot-plus-menu"), placement: "up", align: "start", gap: 4, onOpen: buildPlusMenu });
      byId("btn-copilot-new")?.addEventListener("click", () => {
        // 연출 중이면 쓰던 부분도 적용하지 않고 버린다.
        copilotActions.abortPerformance();
        stopActiveRun();
        dismissPreview();
        sessionAnchor?.resetSession(true);
        resetSessionExtras();
        messages.length = 0;
        copilotActions.clearUndo();
        const inputEl = byId("copilot-input");
        if (inputEl) {
          inputEl.value = "";
          autoGrowTextarea(inputEl);
        }
        renderThread();
        syncComposerControls();
      });
      // 모드는 드롭다운에서 고른다(질문=ask, 편집=edit). 읽기 전용 모듈(PDF)과 실행 중에는 열리지 않는다.
      byId("copilot-mode-menu").addEventListener("click", (ev) => {
        const choice = ev.target?.closest?.("[data-mode-choice]")?.dataset.modeChoice;
        if (!choice || running || ASK_ONLY_MODULES.has(getActiveModule())) return;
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
        const clipped = host.__EASYOFFICE_COPILOT_TEXT__.clipUtf8Bytes(inputEl.value, MAX_PROMPT_BYTES);
        if (clipped !== inputEl.value) inputEl.value = clipped;
        autoGrowTextarea(inputEl);
        renderWelcome();
        syncComposerControls();
        panelExtras?.onDraftChanged(messages.at(-1)?.id || "");
      });
      inputEl?.addEventListener("keydown", (ev) => {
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
      for (const type of ["focusin", "keyup", "input", "click"]) {
        document.addEventListener(type, () => syncSelectionBadge());
      }
      host.addEventListener?.("resize", () => {
        resizerControl.apply();
        modelUi.repositionMenu();
      });
      resizerControl.bind();
      panelExtras?.bind();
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

    return {
      bind,
      toggle,
      setOpen,
      onDocumentOpened: () => {
        dismissPreview();
        copilotGhost?.dismiss?.();
        sessionAnchor?.resetSession(true);
        resetSessionExtras();
        syncPanelChrome();
      },
      onModuleChanged: () => {
        dismissPreview();
        copilotGhost?.dismiss?.();
        sessionAnchor?.syncActiveModule(getActiveModule());
        resetSessionExtras();
        if (getActiveModule() === "HWP") void copilotActions.refreshHwpSnapshot?.().then(() => syncSelectionBadge()).catch(() => {});
        syncPanelChrome();
      },
      syncSelection: () => syncSelectionBadge(),
      isPerforming: () => copilotActions.isPerforming(),
      whenIdle: () => copilotActions.whenIdle(),
      getSessionUsage: () => usageTracker?.snapshot?.() || null,
      ghost: copilotGhost,
    };
  }

  host.__EASYOFFICE_CREATE_COPILOT_UI__ = createCopilotUi;
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
