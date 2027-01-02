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
  const PII_SHIELD_LABELS = Object.freeze([
    ["rrn", "주민번호"],
    ["phone", "연락처"],
    ["email", "이메일"],
    ["card", "카드번호"],
    ["account", "계좌번호"],
    ["passport", "여권번호"],
    ["driverLicense", "운전면허"],
    ["bizNo", "사업자번호"],
  ]);

  function formatPiiShieldChip(summary, piiMode) {
    if (!summary || typeof summary !== "object") return "";
    const total = Number(summary.total) || 0;
    if (total <= 0) return "";
    const parts = [];
    for (const [key, label] of PII_SHIELD_LABELS) {
      const n = Number(summary[key]) || 0;
      if (n > 0) parts.push(`${label} ${n}`);
    }
    const prefix = piiMode === "block_egress"
      ? "외부 전송 차단"
      : piiMode === "mandatory"
        ? "개인정보 보호 필수"
        : "개인정보 보호";
    return parts.length > 0 ? `${prefix} · ${parts.join(" · ")}` : `${prefix} · ${total}건`;
  }

  function createCopilotUi(deps) {
    const { document, invokeIpc, canStreamIpc, getActiveModule, isImeComposing, setStatusFeedback } = deps;
    const revisionsApi = host.__CONSORSOFFICE_COPILOT_REVISIONS__;
    let revisionsPanel = null;
    let copilotActionsRef = null;
    const docBlocksOfEditor = (editor) => (
      host.__CONSORSOFFICE_COPILOT_DOC_HTML__?.docBlocksOf
        ? host.__CONSORSOFFICE_COPILOT_DOC_HTML__.docBlocksOf(editor)
        : Array.from(editor?.querySelectorAll?.("p, h1, h2, h3, h4, ul, ol, blockquote, table") || [])
          .filter((el) => el.parentElement === editor && !el.hidden && !el.classList?.contains?.("manuscript-notice"))
    );
    const applyDocBlockDelta = async (targetPatch) => {
      if (!copilotActionsRef?.applyDocBlockDeltaNodes || !Array.isArray(targetPatch?.afterBlocks)) {
        return { ok: false, reason: "문서 편집 영역을 찾을 수 없습니다." };
      }
      const res = copilotActionsRef.applyDocBlockDeltaNodes(targetPatch.afterBlocks);
      if (!res.ok) return res;
      deps.getWorkspacePanels?.()?.saveActiveDocTabState?.();
      deps.getWorkspacePanels?.()?.computeSmartStats?.();
      deps.getWorkspacePanels?.()?.renderModuleOutline?.(targetPatch.module || "DOC");
      return res;
    };
    const revertHwpEdit = async ({ afterGeneration, undoSteps } = {}) => {
      if (!copilotActionsRef?.undoHwpTurn) return false;
      return copilotActionsRef.undoHwpTurn(afterGeneration, undoSteps || 1);
    };
    const revisionStore = revisionsApi?.createRevisionStore?.({
      document, docTabStore: deps.docTabStore, sheetDataStore: deps.sheetDataStore, captureSnapshot: deps.captureWorkspaceSnapshot,
      restoreSnapshot: deps.restoreWorkspaceSnapshot, applyDocBlockDelta, revertHwpEdit, commitDeferredUndoSnapshot: deps.commitDeferredUndoSnapshot,
      getHistoryMutationEpoch: deps.getHistoryMutationEpoch, getActiveModule,
      syncAfterRestore: (mod) => { host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.(); host.__CONSORSOFFICE_COPILOT_INLINE__?.markPagesLossDirty?.(document); if (mod === "SHEET" || getActiveModule() === "SHEET") void deps.getSheetController?.()?.recalculateActiveSheetFormulas?.({ updateFocusedDisplay: true }); deps.noteActivity?.(); syncSelectionBadge({ forcePages: true }); },
      onChange: () => {
        revisionsPanel?.render();
        const mod = getActiveModule();
        if (mod === "DOC" || mod === "SHEET") {
          const list = typeof revisionStore?.list === "function" ? revisionStore.list() : [];
          host.__CONSORSOFFICE_COPILOT_OVERVIEW_RULER__?.syncFromCopilot?.({ module: mod, revisions: list });
        }
      },
    }) || null;
    const onAiEditCommitted = (info) => revisionStore?.recordAiEdit(info);
    const onAiTurnUndone = (info) => revisionStore?.recordExternalAiRevert(info);
    const prefsApi = host.__CONSORSOFFICE_COPILOT_PREFS__;
    const uiPrefsStore = prefsApi?.createCopilotPrefsStore?.({ catalog: host.__CONSORSOFFICE_COPILOT_CATALOG__ }) || null;
    let hideAiCursorOverride = null;
    let activeCursorInstance = null;
    let telemetryCursor = null;
    const isAiCursorHidden = () => {
      if (hideAiCursorOverride !== null) return hideAiCursorOverride;
      return Boolean(uiPrefsStore?.getHideAiCursor?.());
    };
    const setAiCursorHidden = (next) => {
      hideAiCursorOverride = Boolean(next);
      void uiPrefsStore?.setHideAiCursor?.(hideAiCursorOverride);
      activeCursorInstance?.setHiddenByPref?.(hideAiCursorOverride);
      if (telemetryCursor && telemetryCursor !== activeCursorInstance) {
        telemetryCursor.setHiddenByPref?.(hideAiCursorOverride);
      }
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
    copilotActionsRef = copilotActions;
    const taintTracker = host.__CONSORSOFFICE_COPILOT_TAINT_GUARD__?.createTaintTracker?.() || null;
    const planModeCtrl = host.__CONSORSOFFICE_COPILOT_PLAN_MODE__?.createPlanModeController?.({ invokeIpc }) || null;
    const ensureMcpApprovalDialog = () => {
      let dlg = document.getElementById("copilot-mcp-approval-dialog");
      if (dlg) return dlg;
      dlg = document.createElement("dialog");
      dlg.id = "copilot-mcp-approval-dialog";
      dlg.className = "tool-dialog";
      dlg.setAttribute("aria-labelledby", "copilot-mcp-approval-title");

      const wrap = document.createElement("div");
      wrap.className = "dialog-wrap";

      const titleBar = document.createElement("div");
      titleBar.className = "dialog-title";
      const titleSpan = document.createElement("span");
      titleSpan.id = "copilot-mcp-approval-title";
      titleSpan.textContent = "외부 MCP 도구 승인";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "dialog-close";
      closeBtn.setAttribute("aria-label", "닫기");
      closeBtn.textContent = "×";
      titleBar.appendChild(titleSpan);
      titleBar.appendChild(closeBtn);

      const body = document.createElement("div");
      body.className = "dialog-body";
      const mkOutputRow = (labelText, outputId) => {
        const row = document.createElement("div");
        row.className = "dialog-row";
        const lbl = document.createElement("span");
        lbl.className = "dialog-label";
        lbl.textContent = labelText;
        const out = document.createElement("output");
        out.id = outputId;
        out.className = "dialog-preview-code";
        row.appendChild(lbl);
        row.appendChild(out);
        return row;
      };
      body.appendChild(mkOutputRow("도구", "copilot-mcp-approval-tool"));
      body.appendChild(mkOutputRow("보안 상태", "copilot-mcp-approval-alert"));
      body.appendChild(mkOutputRow("인자", "copilot-mcp-approval-args"));

      const footer = document.createElement("div");
      footer.className = "dialog-footer";
      const mkBtn = (id, label, primary = false) => {
        const b = document.createElement("button");
        b.id = id;
        b.type = "button";
        b.className = primary ? "dialog-btn dialog-btn-primary" : "dialog-btn";
        b.textContent = label;
        return b;
      };
      footer.appendChild(mkBtn("btn-copilot-mcp-approve-deny", "거부"));
      footer.appendChild(mkBtn("btn-copilot-mcp-approve-persist", "항상 허용"));
      footer.appendChild(mkBtn("btn-copilot-mcp-approve-session", "세션 동안 허용"));
      footer.appendChild(mkBtn("btn-copilot-mcp-approve-once", "이번 1회 허용", true));

      wrap.appendChild(titleBar);
      wrap.appendChild(body);
      wrap.appendChild(footer);
      dlg.appendChild(wrap);
      (document.body || document.documentElement)?.appendChild?.(dlg);
      return dlg;
    };

    const requestMcpApprovalModal = (toolReq) => new Promise((resolve) => {
      const dlg = ensureMcpApprovalDialog();
      if (!dlg) {
        resolve({ approved: false, scope: "once" });
        return;
      }
      const nameEl = document.getElementById("copilot-mcp-approval-tool");
      const alertEl = document.getElementById("copilot-mcp-approval-alert");
      const argsEl = document.getElementById("copilot-mcp-approval-args");
      const onceBtn = document.getElementById("btn-copilot-mcp-approve-once");
      const sessionBtn = document.getElementById("btn-copilot-mcp-approve-session");
      const persistBtn = document.getElementById("btn-copilot-mcp-approve-persist");
      const denyBtn = document.getElementById("btn-copilot-mcp-approve-deny");
      const closeBtn = dlg.querySelector(".dialog-close");

      if (nameEl) nameEl.textContent = `${String(toolReq?.serverId || "")} · ${String(toolReq?.toolName || toolReq?.name || "")}`;
      if (alertEl) {
        const flags = [];
        if (toolReq?.rugPullDetected) flags.push("스키마 변경됨");
        if (toolReq?.shadowingDetected) flags.push("도구 이름 충돌");
        if (toolReq?.tainted) flags.push("비신뢰 입력 세션");
        alertEl.textContent = flags.join(" · ");
        alertEl.hidden = flags.length === 0;
      }
      if (argsEl) {
        try {
          argsEl.textContent = JSON.stringify(toolReq?.arguments ?? {}).slice(0, 512);
        } catch {
          argsEl.textContent = "{}";
        }
      }
      const forbidPersist = Boolean(
        modelUi?.getEnterprisePolicy?.()?.mcpForbidAllow
        || toolReq?.rugPullDetected
        || toolReq?.tainted,
      );
      if (persistBtn) persistBtn.disabled = forbidPersist;

      const prevFocus = document.activeElement;
      let settled = false;
      const finish = (decision) => {
        if (settled) return;
        settled = true;
        onceBtn?.removeEventListener?.("click", onOnce);
        sessionBtn?.removeEventListener?.("click", onSession);
        persistBtn?.removeEventListener?.("click", onPersist);
        denyBtn?.removeEventListener?.("click", onDeny);
        closeBtn?.removeEventListener?.("click", onDeny);
        dlg.removeEventListener?.("cancel", onDeny);
        dlg.removeEventListener?.("keydown", onKeyDown);
        if (typeof dlg.close === "function") dlg.close();
        else dlg.open = false;
        const canRestore = prevFocus
          && prevFocus !== document.body
          && prevFocus.isConnected !== false
          && typeof prevFocus.focus === "function"
          && (!prevFocus.closest || !prevFocus.closest("[hidden]"));
        if (canRestore) {
          prevFocus.focus();
        } else {
          document.getElementById("copilot-input")?.focus?.();
        }
        resolve(decision);
      };
      const onOnce = () => finish({ approved: true, scope: "once" });
      const onSession = () => finish({ approved: true, scope: "session" });
      const onPersist = () => finish({ approved: true, scope: "persist" });
      const onDeny = () => finish({ approved: false, scope: "once" });
      const onKeyDown = (ev) => {
        if (ev?.key === "Escape") {
          ev.preventDefault?.();
          onDeny();
        }
      };

      onceBtn?.addEventListener?.("click", onOnce);
      sessionBtn?.addEventListener?.("click", onSession);
      persistBtn?.addEventListener?.("click", onPersist);
      denyBtn?.addEventListener?.("click", onDeny);
      closeBtn?.addEventListener?.("click", onDeny);
      dlg.addEventListener?.("cancel", onDeny);
      dlg.addEventListener?.("keydown", onKeyDown);

      if (typeof dlg.showModal === "function") {
        if (!dlg.open) dlg.showModal();
      } else {
        dlg.open = true;
      }
      onceBtn?.focus?.();
    });
    const mcpClient = host.__CONSORSOFFICE_COPILOT_MCP_UI__?.createCopilotMcpClient?.({
      invokeIpc,
      onNotify: (msg) => setStatusFeedback?.(msg),
      onRequestApproval: requestMcpApprovalModal,
      getSessionTaint: () => taintTracker?.toWirePayload?.() || { integrity: "trusted", confidentiality: "O" },
    }) || null;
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
    let activeTelemetryAnchor = null;
    const screenRectSafe = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") return null;
      return host.__CONSORSOFFICE_ZOOM__?.screenRect?.(el) ?? el.getBoundingClientRect();
    };
    const computeOffscreenDirection = (rect) => {
      if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.left)) return null;
      const winRef = document.defaultView || host;
      const vw = Number(winRef?.innerWidth) || document.documentElement?.clientWidth || 1280;
      const vh = Number(winRef?.innerHeight) || document.documentElement?.clientHeight || 800;
      if (rect.bottom < 0 || rect.top < 0) return "up";
      if (rect.top > vh || rect.bottom > vh) return "down";
      if (rect.right < 0 || rect.left < 0) return "left";
      if (rect.left > vw || rect.right > vw) return "right";
      return null;
    };
    const TELEMETRY_FADEOUT_DELAY_MS = 1500;
    const TELEMETRY_PHASE_LABELS = Object.freeze({
      thinking: "생각하는 중",
      drafting: "작성하는 중",
      tool_planning: "문서 확인 중",
      verifying: "검증하는 중",
      reading: "읽는 중",
      editing: "고치는 중",
      reviewing: "검토 중",
    });
    const parseNonNegInt = (val) => {
      if (val === undefined || val === null || val === "") return null;
      const n = Number(val);
      return Number.isInteger(n) && n >= 0 ? n : null;
    };
    const humanizeTelemetryToken = (raw, ev = {}) => {
      const s = String(raw || "").trim();
      if (!s) return "";
      const lower = s.toLowerCase();
      if (Object.hasOwn(TELEMETRY_PHASE_LABELS, lower)) return TELEMETRY_PHASE_LABELS[lower];
      const toolMatch = /^tool:([A-Za-z0-9_.-]+)$/i.exec(s);
      if (toolMatch) {
        const describeTool = host.__CONSORSOFFICE_COPILOT_STEP_LABELS__?.describeToolCall;
        const toolCallLike = { ...ev, name: toolMatch[1] };
        return typeof describeTool === "function" ? describeTool(toolCallLike) : "문서 내용 확인";
      }
      const paraMatch = /^paragraph:(\d+)$/i.exec(s);
      if (paraMatch) return `문단 ${Number(paraMatch[1]) + 1}`;
      const slideMatch = /^slide:(\d+)$/i.exec(s);
      if (slideMatch) return `슬라이드 ${Number(slideMatch[1]) + 1}`;
      const pageMatch = /^page:(\d+)$/i.exec(s);
      if (pageMatch) return `${Math.max(1, Number(pageMatch[1]))}쪽`;
      return s;
    };
    let telemetryFadeTimer = null;
    let fadingTelemetryCursor = null;
    const cancelTelemetryFadeout = ({ destroyFading = true } = {}) => {
      if (telemetryFadeTimer !== null) {
        (host.clearTimeout || clearTimeout)(telemetryFadeTimer);
        telemetryFadeTimer = null;
      }
      const fading = fadingTelemetryCursor;
      fadingTelemetryCursor = null;
      if (destroyFading && fading) {
        if (activeCursorInstance === fading) activeCursorInstance = null;
        presence?.detachCursor?.(fading);
        fading.hide?.();
        fading.destroy?.();
      }
    };
    const ensureTelemetryCursor = () => {
      cancelTelemetryFadeout({ destroyFading: true });
      if (telemetryCursor) return telemetryCursor;
      const cursorApi = host.__CONSORSOFFICE_COPILOT_CURSOR__;
      if (!cursorApi?.createCopilotCursor) return null;
      telemetryCursor = cursorApi.createCopilotCursor({ document, win: document.defaultView || host });
      telemetryCursor.setHiddenByPref?.(isAiCursorHidden());
      telemetryCursor.show();
      activeCursorInstance = telemetryCursor;
      presence?.attachCursor?.(telemetryCursor);
      return telemetryCursor;
    };
    const cleanupTelemetryCursor = ({ immediate = false, fadeDelayMs = 0 } = {}) => {
      if (immediate || isReducedMotion()) {
        cancelTelemetryFadeout({ destroyFading: true });
        const cur = telemetryCursor;
        telemetryCursor = null;
        if (!cur) return;
        if (activeCursorInstance === cur) activeCursorInstance = null;
        presence?.detachCursor?.(cur);
        cur.hide?.();
        cur.destroy?.();
        return;
      }
      const cur = telemetryCursor;
      if (!cur) return;
      telemetryCursor = null;
      cancelTelemetryFadeout({ destroyFading: true });
      const delay = Number.isFinite(Number(fadeDelayMs)) ? Math.max(0, Number(fadeDelayMs)) : 0;
      if (delay > 0) {
        fadingTelemetryCursor = cur;
        cur.element?.classList?.add?.("is-fading-out");
        telemetryFadeTimer = (host.setTimeout || setTimeout)(() => {
          telemetryFadeTimer = null;
          const targetCur = fadingTelemetryCursor;
          fadingTelemetryCursor = null;
          if (!targetCur) return;
          if (activeCursorInstance === targetCur) activeCursorInstance = null;
          presence?.detachCursor?.(targetCur);
          void targetCur.exit?.({ reducedMotion: isReducedMotion() });
        }, delay);
      } else {
        if (activeCursorInstance === cur) activeCursorInstance = null;
        presence?.detachCursor?.(cur);
        void cur.exit?.({ reducedMotion: isReducedMotion() });
      }
    };
    const resolveTelemetryTarget = (mod, ev = {}) => {
      const rawCursorTarget = String(ev.cursorTarget || "").trim();
      const rawPhase = String(ev.phaseLabel || "").trim();
      const toolTargetMatch = /^tool:([A-Za-z0-9_.-]+)$/i.exec(rawCursorTarget);
      let label = humanizeTelemetryToken(rawCursorTarget || ev.affectedBounds || rawPhase, ev);
      let rect = null;
      let anchor = null;

      const parseParagraphTarget = () => {
        const explicit = parseNonNegInt(ev.paragraphIndex) ?? parseNonNegInt(ev.startIndex);
        if (explicit !== null) return explicit;
        const m = /^paragraph:(\d+)$/i.exec(rawCursorTarget);
        if (m) return Number(m[1]);
        const ko = /^문단\s*(\d+)/.exec(rawCursorTarget);
        if (ko) return Math.max(0, Number(ko[1]) - 1);
        return null;
      };

      if (mod === "DOC") {
        const idx = parseParagraphTarget();
        const editor = byId("doc-editor");
        const blocks = docBlocksOfEditor(editor);
        const el = idx !== null && blocks.length > 0 ? blocks[Math.min(blocks.length - 1, idx)] : blocks[0];
        rect = screenRectSafe(el) || screenRectSafe(editor);
        if (idx !== null) {
          const koLabel = `문단 ${idx + 1}`;
          label = toolTargetMatch ? humanizeTelemetryToken(rawCursorTarget, ev) : koLabel;
          anchor = { module: "DOC", paragraphIndex: idx, label: koLabel };
        }
      } else if (mod === "SHEET") {
        const rawSpec = String(ev.range || ev.affectedBounds || (toolTargetMatch ? "" : rawCursorTarget) || "").trim();
        let parsedSheet = "";
        let rawRange = rawSpec;
        const bangMatch = /^('(?:[^']|'')+'|[^!]+)!(.+)$/.exec(rawSpec);
        if (bangMatch) {
          const shTok = bangMatch[1];
          parsedSheet = shTok.startsWith("'") && shTok.endsWith("'")
            ? shTok.slice(1, -1).replace(/''/g, "'")
            : shTok.trim();
          rawRange = bangMatch[2].trim();
        }
        const sheet = String(parsedSheet || ev.sheet || deps.getActiveSheetName?.() || "");
        const upperRange = rawRange.toUpperCase().replace(/\$/g, "");
        const firstCoord = upperRange.split(":")[0] || "";
        if (firstCoord && /^[A-Z]{1,3}\d{1,7}$/.test(firstCoord)) {
          const td = document.querySelector?.(`#sheet-grid td[data-cell="${firstCoord}"]`);
          const tdRect = screenRectSafe(td);
          if (tdRect && (tdRect.width > 0 || tdRect.height > 0)) {
            rect = tdRect;
          } else {
            const p = host.__CONSORSOFFICE_SHEET_REFS__?.parseRef?.(firstCoord);
            const ov = deps.getSheetController?.()?.getCanvasOverlay?.();
            const cellBox = p && ov?.getCellRect ? ov.getCellRect(p.row, p.col) : null;
            const sheetVp = byId("sheet-viewport");
            const vpRect = screenRectSafe(sheetVp);
            if (cellBox && vpRect) {
              const zoomScale = host.__CONSORSOFFICE_ZOOM__?.visualScale?.(sheetVp) || 1;
              const sx = cellBox.x * zoomScale;
              const sy = cellBox.y * zoomScale;
              const sw = cellBox.width * zoomScale;
              const shPx = cellBox.height * zoomScale;
              rect = {
                left: vpRect.left + sx,
                top: vpRect.top + sy,
                width: sw,
                height: shPx,
                right: vpRect.left + sx + sw,
                bottom: vpRect.top + sy + shPx,
              };
            }
          }
          const rangeLabel = upperRange || firstCoord;
          label = toolTargetMatch ? humanizeTelemetryToken(rawCursorTarget, ev) : (parsedSheet ? `${parsedSheet}!${rangeLabel}` : rangeLabel);
          anchor = { module: "SHEET", sheet, range: rangeLabel, label };
        }
        if (!rect) rect = screenRectSafe(byId("sheet-viewport"));
      } else if (mod === "SLIDE") {
        let idx = parseNonNegInt(ev.slideIndex);
        if (idx === null) {
          const sm = /^slide:(\d+)$/i.exec(rawCursorTarget);
          if (sm) idx = Number(sm[1]);
          else {
            const ko = /^슬라이드\s*(\d+)/.exec(rawCursorTarget);
            if (ko) idx = Math.max(0, Number(ko[1]) - 1);
          }
        }
        const resolvedIdx = idx !== null ? idx : (deps.getActiveSlideIndex?.() ?? 0);
        rect = screenRectSafe(byId("slide-stage-box"));
        const koLabel = `슬라이드 ${resolvedIdx + 1}`;
        label = toolTargetMatch ? humanizeTelemetryToken(rawCursorTarget, ev) : koLabel;
        anchor = { module: "SLIDE", slideIndex: resolvedIdx, label: koLabel };
      } else if (mod === "HWP") {
        const idx = parseParagraphTarget();
        rect = screenRectSafe(byId("hwp-frame")) || screenRectSafe(byId("pane-hwp"));
        if (idx !== null) {
          const koLabel = `문단 ${idx + 1}`;
          label = toolTargetMatch ? humanizeTelemetryToken(rawCursorTarget, ev) : koLabel;
          anchor = { module: "HWP", paragraphIndex: idx, label: koLabel };
        }
      } else if (mod === "PDF") {
        rect = screenRectSafe(byId("pdf-page-card"));
        let pageNum = parseNonNegInt(ev.page);
        if (pageNum === null) {
          const pm = /^page:(\d+)$/i.exec(rawCursorTarget);
          if (pm) pageNum = Number(pm[1]);
          else {
            const ko = /^(\d+)\s*쪽/.exec(rawCursorTarget);
            if (ko) pageNum = Number(ko[1]);
          }
        }
        if (pageNum !== null && pageNum >= 1) {
          const koLabel = `${pageNum}쪽`;
          label = toolTargetMatch ? humanizeTelemetryToken(rawCursorTarget, ev) : koLabel;
          anchor = { module: "PDF", page: pageNum, label: koLabel };
        }
      }
      const direction = computeOffscreenDirection(rect);
      return { label, rect, direction, anchor };
    };
    const handleTelemetryEvent = (mod, ev = {}) => {
      const target = resolveTelemetryTarget(mod, ev);
      if (target.anchor) activeTelemetryAnchor = target.anchor;
      const rawPhase = String(ev.phaseLabel || "").trim();
      const phaseLower = rawPhase.toLowerCase();
      const statusMap = {
        thinking: "reading",
        drafting: "editing",
        tool_planning: "reading",
        verifying: "reviewing",
      };
      const presenceState = statusMap[phaseLower] || "reading";
      const localizedPhase = humanizeTelemetryToken(rawPhase, ev);
      const localizedTarget = target.label || localizedPhase || "";
      cameraFsm?.updateTarget?.({
        label: localizedTarget,
        direction: target.direction,
        anchor: target.anchor || activeTelemetryAnchor,
      });
      const tickerText = localizedPhase || localizedTarget;
      if (tickerText) {
        presence?.pushTicker?.(tickerText, { completed: false });
      }
      if (!isReducedMotion()) {
        const cur = ensureTelemetryCursor();
        if (cur && target.rect) {
          const tx = Math.round(target.rect.left + Math.min(24, Math.max(4, target.rect.width * 0.25)));
          const ty = Math.round(target.rect.top + Math.min(16, Math.max(4, target.rect.height * 0.5)));
          cur.ingestTarget(tx, ty, { status: presenceState, reducedMotion: false });
        }
      }
      if (mod === "HWP" && target.anchor && Number.isInteger(target.anchor.paragraphIndex)) {
        const hlKind = presenceState === "editing" ? "edit" : presenceState === "reviewing" ? "verify" : "read";
        void copilotActions.highlightHwpTarget?.({
          paragraphIndex: target.anchor.paragraphIndex,
          label: target.label || localizedPhase || "",
          kind: hlKind,
          autoScroll: Boolean(cameraFsm?.canAutoScroll?.()),
        });
      }
    };
    const locateActiveAiTarget = (state) => {
      const anchor = state?.targetAnchor || activeTelemetryAnchor;
      if (anchor) {
        void copilotActions.locateTarget(anchor).then(() => syncSelectionBadge());
        return true;
      }
      const fallbackMod = getActiveModule();
      const firstLoc = pendingAuditEntry?.change?.changes?.entries?.[0]?.location;
      if (firstLoc) {
        void copilotActions.locateTarget(firstLoc).then(() => syncSelectionBadge());
        return true;
      }
      if (fallbackMod === "SLIDE") {
        void copilotActions.locateTarget({ module: "SLIDE", slideIndex: deps.getActiveSlideIndex?.() ?? 0, label: `슬라이드 ${(deps.getActiveSlideIndex?.() ?? 0) + 1}` });
        return true;
      }
      return false;
    };
    const jumpToFirstConflict = (state) => {
      const change = pendingAuditEntry?.change;
      const firstCell = change?.conflictCells?.[0];
      if (firstCell) {
        const sheet = typeof firstCell === "object" ? (firstCell.sheet || change.sheet || deps.getActiveSheetName?.()) : (change.sheet || deps.getActiveSheetName?.());
        const coord = typeof firstCell === "object" ? (firstCell.coord || firstCell.cell || "") : String(firstCell).replace(/^[^!]+!/, "");
        if (coord) {
          void copilotActions.locateTarget({ module: "SHEET", sheet, range: coord, label: coord }).then(() => syncSelectionBadge());
          return;
        }
      }
      const firstBlock = change?.conflictBlocks?.[0];
      if (firstBlock !== undefined) {
        const idx = typeof firstBlock === "number" ? firstBlock : Number(firstBlock?.index);
        if (Number.isInteger(idx) && idx >= 0) {
          void copilotActions.locateTarget({ module: change?.mod || getActiveModule(), paragraphIndex: idx, label: `문단 ${idx + 1}` }).then(() => syncSelectionBadge());
          return;
        }
      }
      locateActiveAiTarget(state);
    };
    if (presence) {
      presenceApi?.registerActivePresence?.(presence);
      presence.bindCameraFsm?.(cameraFsm, {
        onFollowClick: (state, followed) => {
          if (followed || state?.targetAnchor || activeTelemetryAnchor) {
            locateActiveAiTarget(state);
          }
        },
        onJumpConflict: (state) => jumpToFirstConflict(state),
      });
      copilotActions.setPresenceCursorHook?.((cursor) => {
        activeCursorInstance = cursor || telemetryCursor || null;
        if (cursor) {
          cursor.setHiddenByPref?.(isAiCursorHidden());
          presence.attachCursor(cursor);
        } else if (telemetryCursor) {
          presence.attachCursor(telemetryCursor);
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
      onJumpCell: ({ sheet, cell }) => {
        if (!cell) return;
        void copilotActions.locateTarget({
          module: "SHEET",
          sheet: sheet || deps.getActiveSheetName?.(),
          range: cell,
          label: cell,
        }).then(() => syncSelectionBadge());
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
      onChanged: () => {
        instantApplyOverride = null;
        syncComposerControls();
        threadCtrl?.syncUsageMeter();
        renderPiiShield();
      },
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

    function handleCiteClick(target) {
      if (!target || typeof target !== "object") return;
      const activeMod = getActiveModule();
      if (target.kind === "pdf_page" && Number.isInteger(target.page)) {
        void copilotActions.locateTarget({ module: "PDF", page: target.page, label: target.label || `${target.page}쪽` }).then(() => syncSelectionBadge());
        return;
      }
      if (target.kind === "doc_paragraph" && Number.isInteger(target.paragraphIndex)) {
        const mod = activeMod === "HWP" ? "HWP" : "DOC";
        void copilotActions.locateTarget({ module: mod, paragraphIndex: target.paragraphIndex, label: target.label || `문단 ${target.paragraphIndex + 1}` }).then(() => {
          if (mod === "HWP") {
            void copilotActions.highlightHwpTarget?.({
              paragraphIndex: target.paragraphIndex,
              label: target.label || `문단 ${target.paragraphIndex + 1}`,
              kind: "read",
              autoScroll: true,
            });
          }
          syncSelectionBadge();
        });
        return;
      }
      if (target.kind === "doc_table" && Number.isInteger(target.tableIndex)) {
        const mod = activeMod === "HWP" ? "HWP" : "DOC";
        void copilotActions.locateTarget({ module: mod, tableIndex: target.tableIndex, label: target.label || `표 ${target.tableIndex + 1}` }).then(() => syncSelectionBadge());
        return;
      }
      if (target.kind === "slide" && Number.isInteger(target.slideIndex)) {
        void copilotActions.locateTarget({ module: "SLIDE", slideIndex: target.slideIndex, label: target.label || `슬라이드 ${target.slideIndex + 1}` }).then(() => syncSelectionBadge());
        return;
      }
      if (target.kind === "sheet_range" && target.range) {
        void copilotActions.locateTarget({
          module: "SHEET",
          sheet: target.sheet || deps.getActiveSheetName?.(),
          range: target.range,
          label: target.label || target.range,
        }).then(() => syncSelectionBadge());
      }
    }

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
        onCiteClick: (target) => handleCiteClick(target),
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

    let draftPiiSummary = null;
    let draftPiiScannedText = "";
    let draftPiiScanFailed = false;
    let draftPiiTimer = null;
    let draftPiiSeq = 0;

    function isRemoteProviderSelected() {
      const provKind = modelUi.currentProviderPayload?.()?.kind || "";
      const provMeta = host.__CONSORSOFFICE_COPILOT_CATALOG__?.getProvider?.(provKind);
      return provMeta?.isLocal !== true;
    }

    function isRemotePiiEgressBlocked() {
      const piiMode = modelUi.getEnterprisePolicy?.()?.piiMode;
      if (piiMode !== "block_egress") return false;
      if (!isRemoteProviderSelected()) return false;
      if (draftPiiScanFailed) return true;
      return typeof draftPiiSummary?.total === "number" && draftPiiSummary.total > 0;
    }

    function renderPiiShield() {
      const chip = byId("copilot-pii-shield");
      if (!chip) return;
      const piiMode = modelUi.getEnterprisePolicy?.()?.piiMode || "optional";
      const text = piiMode === "block_egress" && draftPiiScanFailed && isRemoteProviderSelected()
        ? "개인정보 검사 실패 · 외부 전송 차단"
        : formatPiiShieldChip(draftPiiSummary, piiMode);
      chip.textContent = text;
      chip.dataset.piiMode = piiMode;
      chip.hidden = !text;
    }

    async function scanDraftPii(overrideText) {
      const inputEl = byId("copilot-input");
      const raw = String(overrideText !== undefined ? overrideText : (inputEl?.value || "")).trim();
      const seq = ++draftPiiSeq;
      const piiMode = modelUi.getEnterprisePolicy?.()?.piiMode || "optional";
      if (!raw) {
        draftPiiSummary = null;
        draftPiiScannedText = "";
        draftPiiScanFailed = false;
        renderPiiShield();
        syncSendButton();
        return null;
      }
      if (typeof invokeIpc !== "function") {
        draftPiiSummary = null;
        draftPiiScannedText = "";
        draftPiiScanFailed = piiMode === "block_egress";
        renderPiiShield();
        syncSendButton();
        return null;
      }
      try {
        const res = await invokeIpc("run_smart_assistant", JSON.stringify({ action: "copilot_scan_pii", text: raw }));
        if (seq !== draftPiiSeq) return null;
        const parsed = typeof res === "string" ? JSON.parse(res) : res;
        const total = parsed?.summary?.total;
        const valid = Boolean(
          parsed
          && typeof parsed === "object"
          && parsed.status === "ok"
          && parsed.summary
          && typeof parsed.summary === "object"
          && typeof total === "number"
          && Number.isInteger(total)
          && total >= 0,
        );
        if (!valid) {
          draftPiiSummary = null;
          draftPiiScannedText = "";
          draftPiiScanFailed = piiMode === "block_egress";
        } else {
          draftPiiSummary = parsed.summary;
          draftPiiScannedText = raw;
          draftPiiScanFailed = false;
        }
      } catch {
        if (seq !== draftPiiSeq) return null;
        draftPiiSummary = null;
        draftPiiScannedText = "";
        draftPiiScanFailed = piiMode === "block_egress";
      }
      renderPiiShield();
      syncSendButton();
      return draftPiiSummary;
    }

    function scheduleDraftPiiScan() {
      if (draftPiiTimer !== null) {
        (host.clearTimeout || clearTimeout)(draftPiiTimer);
        draftPiiTimer = null;
      }
      const raw = String(byId("copilot-input")?.value || "").trim();
      if (!raw) {
        draftPiiSeq += 1;
        draftPiiSummary = null;
        draftPiiScannedText = "";
        draftPiiScanFailed = false;
        renderPiiShield();
        return;
      }
      draftPiiTimer = (host.setTimeout || setTimeout)(() => {
        draftPiiTimer = null;
        void scanDraftPii();
      }, 220);
    }

    function syncPlaybackControls() {
      const row = byId("copilot-playback-row");
      const pauseBtn = byId("btn-copilot-playback-pause");
      const skipBtn = byId("btn-copilot-playback-skip");
      if (!row) return;
      const show = !isInstantApply() && Boolean(copilotActions.isPerforming?.());
      row.hidden = !show;
      if (!show) return;
      const paused = Boolean(copilotActions.isPerformancePaused?.());
      if (pauseBtn) {
        pauseBtn.textContent = paused ? "계속" : "일시 정지";
        pauseBtn.setAttribute("aria-pressed", paused ? "true" : "false");
      }
      if (skipBtn) skipBtn.disabled = false;
    }

    function syncSendButton() {
      const sendBtn = byId("btn-copilot-send");
      if (!sendBtn) return;
      const inputEl = byId("copilot-input");
      const hasDraft = Boolean(String(inputEl?.value || "").trim());
      const piiBlocked = isRemotePiiEgressBlocked();
      sendBtn.disabled = !running && (!hasDraft || piiBlocked);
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
      syncPlaybackControls();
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
      // Avoid synchronous 200k-cell scan on SHEET startTurn: capture lightweight metadata here and hydrate async in finishTurn.
      const { selection, context } = mod === "SHEET" && typeof copilotActions.extractSheetSelectionMeta === "function"
        ? copilotActions.extractSheetSelectionMeta(frozenSelection)
        : copilotActions.extractContext(mod, { target: request.target, frozenSelection });
      const mentions = Array.isArray(request.mentions) ? request.mentions : (clearInput ? (mentionsCtrl?.getMentions?.() || []) : []);
      const attachedImages = Array.isArray(request.images) ? request.images : (clearInput ? (mentionsCtrl?.getImages?.() || []) : []);

      if (clearInput) {
        const inputEl = byId("copilot-input");
        if (inputEl) {
          inputEl.value = "";
          autoGrowTextarea(inputEl);
        }
        draftPiiSummary = null;
        draftPiiScannedText = "";
        draftPiiScanFailed = false;
        renderPiiShield();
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
      const docTargets = (mod === "DOC" || mod === "HWP")
        ? editMode.extractTouchedTargets?.(mod, pendingOps, "")
        : null;
      const baseBlockTexts = (mod === "DOC" || mod === "HWP") && docTargets?.docBlockIndices?.size > 0 ? (() => {
        const snap = Object.create(null);
        const editor = byId("doc-editor");
        const blocks = editor ? docBlocksOfEditor(editor) : [];
        const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
        for (const idx of docTargets.docBlockIndices) {
          if (idx < blocks.length && blocks[idx]) {
            snap[idx] = docHtml ? docHtml.serializeBlockForContext(blocks[idx]) : String(blocks[idx].textContent || "");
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
        baseBlockTexts,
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
      const sampleDiff = Array.isArray(dryRunReport?.sampleDiff) ? dryRunReport.sampleDiff : [];
      const errorSamples = Array.isArray(dryRunReport?.errorSamples) ? dryRunReport.errorSamples : [];
      const hasSheetCanvasOverlay = mod === "SHEET" && Boolean(deps.getSheetController?.()?.getCanvasOverlay?.());
      const hasVectorSheetOp = mod === "SHEET" && pendingOps.some((op) => {
        const k = String(op?.op || op?.type || op?.kind || "");
        return k === "sheet.apply_range_formula" || k === "sheet.normalize_column" || k === "sheet.unmerge_fill" || k === "sheet.merge_by_schema";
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
          module: "SHEET",
          sheet: activeSheet,
          formula: patch.formulaSummary || "",
          changedCount: patch.totalChanged,
          unit: "cell",
          warningCount: warningCells.length,
          coercionWarnings: warningCells,
          sampleDiff,
          errorSamples,
          canCompare,
        });
      } else if (mod === "DOC" || mod === "HWP") {
        const hasTablePatch = pendingOps.some((op) => String(op?.op || op?.type || op?.kind || "") === "doc.table_patch_rows");
        const editor = byId("doc-editor");
        const container = editor?.parentElement;
        let firstModifiedRect = null;
        if (mod === "DOC" && editor) {
          const blocks = docBlocksOfEditor(editor);
          const touchedIndices = docTargets?.docBlockIndices ? [...docTargets.docBlockIndices].sort((a, b) => a - b) : [];
          const firstIdx = touchedIndices.length > 0 ? touchedIndices[0] : (changes.entries?.[0]?.location?.paragraphIndex ?? 0);
          const firstEl = blocks[Math.max(0, Math.min(blocks.length - 1, firstIdx))];
          firstModifiedRect = screenRectSafe(firstEl);
        }
        pendingAuditEntry = entry;
        auditBar?.show({
          phase: "STAGED_REVIEW",
          module: mod,
          formula: hasTablePatch ? "표 행 패치" : "",
          changedCount: totalChanged,
          unit: hasTablePatch ? "row" : "paragraph",
          warningCount: 0,
          canCompare: false,
          ...(firstModifiedRect ? { anchorRect: firstModifiedRect } : {}),
        });
        if (mod === "DOC") {
          const sweep = copilotActions.getSweepController?.();
          if (container && sweep) {
            const containerRect = screenRectSafe(container);
            const sweepBounds = firstModifiedRect && containerRect
              ? {
                left: Math.max(0, Math.round(firstModifiedRect.left - containerRect.left)),
                top: Math.max(0, Math.round(firstModifiedRect.top - containerRect.top)),
                width: Math.max(120, Math.round(firstModifiedRect.width || container.clientWidth || 640)),
                height: Math.max(48, Math.round(firstModifiedRect.height || 240)),
              }
              : { top: 0, left: 0, width: container.clientWidth || 640, height: container.clientHeight || 240 };
            void sweep.runDocSweep(container, sweepBounds, { reducedMotion: isReducedMotion() });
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
        const applyPromise = copilotActions.applyOperationsAnimated(mod, "edit", operations, entry.id, {
          instantApply: isInstantApply(),
          isCancelled: () => token !== undefined && token !== activeRunToken,
        });
        syncPlaybackControls();
        const res = await applyPromise;
        syncPlaybackControls();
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

    function collectTurnAllowedUrls(mod, promptText) {
      const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
      if (typeof docHtml?.extractUrlsFromText !== "function") return null;
      const urls = docHtml.extractUrlsFromText(String(promptText || ""));
      if (mod === "DOC") {
        const editor = byId("doc-editor");
        if (editor) {
          for (const a of Array.from(editor.querySelectorAll?.("a[href]") || [])) {
            const href = a.getAttribute?.("href") || "";
            for (const u of docHtml.extractUrlsFromText(href)) urls.add(u);
          }
          for (const u of docHtml.extractUrlsFromText(String(editor.textContent || "").slice(0, 65536))) urls.add(u);
        }
      }
      return urls;
    }

    function presentEdit(entry, mod, rawOperations, frozenSelection, token, dryRunReport = null, promptText = "") {
      const operations = copilotActions.normalizeOperations(mod, rawOperations, frozenSelection);
      const allowedUrls = collectTurnAllowedUrls(mod, promptText);
      const liveCtx = {
        mod,
        activeSheet: mod === "SHEET" ? deps.getActiveSheetName?.() : "",
        sheetDataStore: deps.sheetDataStore,
        toolRegistry: copilotActions.getToolRegistry?.() || null,
        instantApply: isInstantApply(),
        allowedUrls,
        sessionTaint: taintTracker?.toWirePayload?.() || { integrity: "trusted", confidentiality: "O" },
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
      activeTelemetryAnchor = null;
      auditBar?.hide();
      copilotActions.discardShadow?.();
      copilotActions.clearPreview();
      void copilotActions.clearHwpHighlight?.();
      cleanupTelemetryCursor({ immediate: true });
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
        const needsAsyncSheetSummary = mod === "SHEET" && (context?.sheet?.deferred === true || (Number(context?.sheet?.totalCells) || 0) > 512);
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
        const clipUtf8 = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes || ((s) => String(s || ""));
        const customInstructions = clipUtf8(String(modelUi.currentInstructions?.() || "").trim(), 2048);
        const matchedSkills = skillsStore?.resolveForTurn?.({
          module: mod,
          prompt: turn.request.prompt,
          title: document?.title || "",
        }) || { matched: [], prompt: "" };
        const clippedSkills = clipUtf8(String(matchedSkills.prompt || "").trim(), 3072);
        if (customInstructions) baseReq.instructions = customInstructions;
        if (clippedSkills) baseReq.activeSkillsPrompt = clippedSkills;
        if (taintTracker) {
          if (draftPiiSummary) taintTracker.observePiiSummary(draftPiiSummary);
          if (Array.isArray(turn.mentions) && turn.mentions.length > 0) taintTracker.observeMentions(turn.mentions);
          baseReq.sessionTaint = taintTracker.toWirePayload();
        }
        const PUBLIC_STYLE_PRESETS = new Set(["official_outline", "draft_doc", "press_release"]);
        const chosenStylePreset = String(turn.request?.stylePreset || modelUi.currentStylePreset?.() || "").trim();
        if (PUBLIC_STYLE_PRESETS.has(chosenStylePreset)) {
          baseReq.stylePreset = chosenStylePreset;
        }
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
          taintTracker,
          planModeCtrl,
          consumeSteeringMessage,
          newSubRequestId: (stepIdx) => turn.requestId + "-s" + stepIdx,
          isCancelled: () => token !== activeRunToken,
          onUsageUpdate: (liveUsage) => {
            if (token !== activeRunToken) return;
            const meterEl = byId("copilot-usage-meter");
            if (!meterEl || !threadsApi?.formatUsageMeterText) return;
            const liveText = threadsApi.formatUsageMeterText(liveUsage, modelUi.getContextWindow?.()) || "";
            if (liveText) {
              meterEl.textContent = liveText;
              meterEl.hidden = false;
            }
          },
          onStreamText: (text) => {
            if (token !== activeRunToken) return;
            assistantEntry.streaming = Boolean(text);
            if (smoother) smoother.push(text);
            else showStreamed(assistantEntry, text, token);
          },
          onTelemetry: (ev) => {
            if (token !== activeRunToken) return;
            handleTelemetryEvent(mod, ev);
          },
          onActiveRequestId: (id) => { activeRequestId = id; },
          onPlanStep: (step) => {
            if (token !== activeRunToken || !step || typeof step !== "object") return;
            const label = String(step.label || "").trim();
            if (!label) return;
            const status = step.status === "done" || step.status === "active" || step.status === "pending" ? step.status : "done";
            const stepId = typeof step.stepId === "string" ? step.stepId : "";
            if (stepId) {
              const existing = assistantEntry.steps.find((s) => s && typeof s === "object" && s.stepId === stepId);
              if (existing) {
                existing.label = label;
                existing.status = status;
              } else {
                assistantEntry.steps.push({ stepId, label, status });
              }
            } else {
              assistantEntry.steps.push({ label, status });
            }
            scheduleThrottledStepRender(label);
          },
          onToolStep: (label) => {
            if (token !== activeRunToken) return;
            const clean = String(label || "").trim();
            if (!clean) return;
            const alreadyTracked = assistantEntry.steps.some((s) => s && typeof s === "object" && s.label === clean);
            if (!alreadyTracked) {
              assistantEntry.steps.push({ label: clean, status: "done" });
            }
            scheduleThrottledStepRender(clean);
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
        assistantEntry.piiCategories = res?.piiCategories && typeof res.piiCategories === "object" ? res.piiCategories : null;
        if (!reviewOk) {
          assistantEntry.error = true;
          assistantEntry.reply = (res.review.issues || []).join("; ") || finalReply;
        }
        // Graceful 1,500ms telemetry cursor fadeout on turn end (immediate on reduced motion, cancel, or next run).
        cleanupTelemetryCursor({ immediate: false, fadeDelayMs: TELEMETRY_FADEOUT_DELAY_MS });
        if (mod === "HWP") void copilotActions.clearHwpHighlight?.();
        if (mod === "PDF" && !isInstantApply() && explicitLocs.some((loc) => Number.isInteger(loc?.page))) {
          pdfPointing = true;
          presence?.setState("reading");
          void Promise.resolve(copilotActions.pointAtPdfPages(explicitLocs)).finally(() => {
            pdfPointing = false;
            if (token === activeRunToken && !running) void presence?.exit();
          });
        }
        if (mode === "edit" && ops.length > 0) await presentEdit(assistantEntry, mod, ops, turn.frozenSelection, token, res?.review?.dryRunReport || null, turn.request.prompt);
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
          for (const step of assistantEntry.steps) {
            if (step && typeof step === "object" && step.status !== "done") step.status = "done";
          }
          cleanupTelemetryCursor({ immediate: false, fadeDelayMs: TELEMETRY_FADEOUT_DELAY_MS });
          if (mod === "HWP") void copilotActions.clearHwpHighlight?.();
          const hasStagedReview = assistantEntry.change?.state === "pending" || assistantEntry.change?.state === "conflict";
          if (!hasStagedReview) {
            cameraFsm?.cancel?.();
            if (!pdfPointing) void presence?.exit();
          }
          presence?.pushTicker?.(hasStagedReview ? "검토 준비 완료" : "완료", { completed: true });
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

    async function submitPrompt() {
      const inputEl = byId("copilot-input");
      const sendBtn = byId("btn-copilot-send");
      const prompt = host.__CONSORSOFFICE_COPILOT_TEXT__.clipUtf8Bytes(String(inputEl?.value || "").trim(), MAX_PROMPT_BYTES);
      if (!prompt) return undefined;
      if (!running && sendBtn?.disabled && isRemotePiiEgressBlocked()) {
        setStatusFeedback?.(draftPiiScanFailed
          ? "개인정보 검사에 실패하여 외부 전송이 차단되었습니다"
          : "개인정보 포함으로 외부 전송이 차단되었습니다");
        return undefined;
      }
      const piiMode = modelUi.getEnterprisePolicy?.()?.piiMode;
      if (piiMode === "block_egress" && isRemoteProviderSelected()) {
        if (draftPiiTimer !== null) {
          (host.clearTimeout || clearTimeout)(draftPiiTimer);
          draftPiiTimer = null;
        }
        if (draftPiiScannedText !== prompt || draftPiiScanFailed || draftPiiSummary === null) {
          await scanDraftPii(prompt);
        }
        const verifiedClean = draftPiiScannedText === prompt
          && !draftPiiScanFailed
          && draftPiiSummary !== null
          && typeof draftPiiSummary.total === "number"
          && Number.isInteger(draftPiiSummary.total)
          && draftPiiSummary.total === 0;
        if (!verifiedClean || isRemotePiiEgressBlocked()) {
          const blockedByFindings = draftPiiScannedText === prompt
            && !draftPiiScanFailed
            && typeof draftPiiSummary?.total === "number"
            && draftPiiSummary.total > 0;
          setStatusFeedback?.(blockedByFindings
            ? "개인정보 포함으로 외부 전송이 차단되었습니다"
            : "개인정보 검사에 실패하여 외부 전송이 차단되었습니다");
          return undefined;
        }
      }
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
      cleanupTelemetryCursor({ immediate: true });
      void copilotActions.clearHwpHighlight?.();
      // 연출 중이면 쓰던 부분까지 남기고 멈춘다(요청은 이미 끝났다).
      if (copilotActions.isPerforming()) {
        copilotActions.stopPerformance();
        cameraFsm?.cancel?.();
        syncPlaybackControls();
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
      byId("btn-copilot-playback-pause")?.addEventListener("click", () => {
        if (!copilotActions.isPerforming?.()) return;
        if (copilotActions.isPerformancePaused?.()) copilotActions.resumePerformance?.();
        else copilotActions.pausePerformance?.();
        syncPlaybackControls();
      });
      byId("btn-copilot-playback-skip")?.addEventListener("click", () => {
        if (!copilotActions.isPerforming?.()) return;
        copilotActions.skipPerformance?.();
        syncPlaybackControls();
      });
      // Global Esc during STREAMING cancels the active turn cleanly when no modal dialog or popup menu owns Escape.
      document.addEventListener("keydown", (ev) => {
        if (!ev || ev.key !== "Escape" || !running) return;
        if (typeof document.querySelector === "function") {
          if (document.querySelector("dialog[open]")) return;
          if (document.querySelector(".eo-copilot-popup:not([hidden]), #copilot-model-menu:not([hidden])")) return;
        }
        ev.preventDefault?.();
        ev.stopPropagation?.();
        stopActiveRun();
      }, true);
      // Connect sheet viewport scroll to Rust readViewport mirror for session-backed ranges (200k-row sheets).
      // Lazy guard: check session-backed ranges FIRST so ordinary sheets never eagerly mount <canvas> on scroll.
      const SHEET_VIEWPORT_DEBOUNCE_MS = 80;
      let sheetViewportDebounceTimer = null;
      let lastViewportSyncKey = "";
      const hasSessionBackedSheet = (sheetName) => {
        const sh = String(sheetName || deps.getActiveSheetName?.() || "");
        if (!sh) return false;
        const ranges = host.__CONSORSOFFICE_COPILOT_SHEET_OPS__?.getSessionBackedRanges?.(deps.sheetDataStore, sh);
        return Array.isArray(ranges) && ranges.length > 0;
      };
      const clearSheetViewportDebounce = () => {
        if (sheetViewportDebounceTimer !== null) {
          (host.clearTimeout || clearTimeout)(sheetViewportDebounceTimer);
          sheetViewportDebounceTimer = null;
        }
      };
      const triggerSheetViewportHydration = (targetSheet, { immediate = false } = {}) => {
        if (getActiveModule() !== "SHEET") return false;
        const sh = String(targetSheet || deps.getActiveSheetName?.() || "");
        if (!hasSessionBackedSheet(sh)) return false;
        const runHydrate = () => {
          if (getActiveModule() !== "SHEET") return;
          const curSh = String(targetSheet || deps.getActiveSheetName?.() || "");
          if (!hasSessionBackedSheet(curSh)) return;
          const sc = deps.getSheetController?.();
          const vr = sc?.getCanvasOverlay?.()?.getVisibleRowRange?.() || null;
          const vp = byId("sheet-viewport");
          const key = vr ? `${curSh}:${vr.r0}:${vr.r1}:${vr.c0}:${vr.c1}` : `${curSh}:${vp?.scrollTop ?? 0}:${vp?.scrollLeft ?? 0}`;
          if (!immediate && key === lastViewportSyncKey) return;
          lastViewportSyncKey = key;
          void copilotActions.syncVisibleSheetViewport?.(vr, { sheet: curSh });
        };
        clearSheetViewportDebounce();
        if (immediate) {
          runHydrate();
          return true;
        }
        sheetViewportDebounceTimer = (host.setTimeout || setTimeout)(() => {
          sheetViewportDebounceTimer = null;
          runHydrate();
        }, SHEET_VIEWPORT_DEBOUNCE_MS);
        return true;
      };
      onSheetSwitchedHandler = (targetSheet) => {
        lastViewportSyncKey = "";
        clearSheetViewportDebounce();
        const sh = String(targetSheet || deps.getActiveSheetName?.() || "");
        if (hasSessionBackedSheet(sh)) {
          triggerSheetViewportHydration(sh, { immediate: true });
        }
        syncSelectionBadge();
      };
      const sheetVp = byId("sheet-viewport");
      if (sheetVp && typeof sheetVp.addEventListener === "function") {
        sheetVp.addEventListener("scroll", () => {
          if (getActiveModule() !== "SHEET") return;
          const sh = deps.getActiveSheetName?.() || "";
          if (!hasSessionBackedSheet(sh)) return;
          triggerSheetViewportHydration(sh, { immediate: false });
        });
      }
      document.addEventListener("consorsoffice:sheet-tab-switched", (ev) => {
        onSheetSwitchedHandler?.(ev?.detail?.sheet);
      });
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
        if (inputEl.value.trim() !== draftPiiScannedText) {
          draftPiiSummary = null;
          draftPiiScannedText = "";
        }
        draftPiiScanFailed = false;
        autoGrowTextarea(inputEl);
        renderWelcome();
        syncSendButton();
        scheduleDraftPiiScan();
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
      const extractOfficeAttachmentViaIpc = typeof invokeIpc === "function"
        ? async ({ fileName, bytes, maxOutputBytes }) => {
          const b64 = host.__CONSORSOFFICE_SHEET_UTILS__?.bytesToBase64
            ? host.__CONSORSOFFICE_SHEET_UTILS__.bytesToBase64(bytes, (s) => (host.btoa || btoa)(s))
            : (typeof Buffer === "function"
              ? Buffer.from(bytes).toString("base64")
              : (() => {
                let bin = "";
                for (let i = 0; i < bytes.length; i += 0x8000) {
                  bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                }
                return (host.btoa || btoa)(bin);
              })());
          const raw = await invokeIpc("run_smart_assistant", JSON.stringify({
            action: "copilot_extract_attachment",
            filename: fileName,
            base64: b64,
            ...(Number.isInteger(maxOutputBytes) && maxOutputBytes > 0 ? { maxSummaryBytes: maxOutputBytes } : {}),
          }));
          const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
          if (!parsed || typeof parsed !== "object" || parsed.status === "error" || parsed.ok === false) {
            return { ok: false, error: String(parsed?.error || parsed?.message || "오피스 파일 내용을 추출할 수 없습니다.") };
          }
          return { ok: true, summary: String(parsed.summary ?? parsed.content ?? parsed.text ?? "") };
        }
        : undefined;
      const getOpenTabs = () => {
        if (typeof deps.getOpenTabs === "function") return deps.getOpenTabs();
        if (typeof host.__CONSORSOFFICE_GET_OPEN_TABS__ === "function") return host.__CONSORSOFFICE_GET_OPEN_TABS__();
        const tabs = [];
        const activeMod = getActiveModule();
        const docStore = deps.docTabStore;
        if (docStore && typeof docStore === "object") {
          for (const modKey of ["DOC", "HWP"]) {
            const entry = docStore[modKey];
            if (!entry) continue;
            tabs.push({
              id: `tab-${modKey.toLowerCase()}`,
              title: modKey === "HWP" ? "HWP 문서" : "문서",
              module: modKey,
              active: activeMod === modKey,
              summarize: () => {
                const nodes = Array.isArray(entry.editorNodes) ? entry.editorNodes : [];
                const texts = [];
                const walk = (n) => {
                  if (!n) return;
                  if (typeof n.v === "string") texts.push(n.v);
                  if (Array.isArray(n.children)) for (const c of n.children) walk(c);
                };
                for (const n of nodes.slice(0, 60)) walk(n);
                return texts.join(" ").replace(/\s+/g, " ").trim();
              },
            });
          }
        }
        if (deps.sheetDataStore && typeof deps.sheetDataStore === "object") {
          const sheetNames = Object.keys(deps.sheetDataStore);
          if (sheetNames.length > 0) {
            tabs.push({
              id: "tab-sheet",
              title: `시트 (${sheetNames[0]})`,
              module: "SHEET",
              active: activeMod === "SHEET",
              summarize: () => sheetNames.slice(0, 6).map((sh) => {
                const cells = deps.sheetDataStore[sh] || {};
                const coords = Object.keys(cells).slice(0, 12);
                return `${sh}: ${coords.map((c) => `${c}=${cells[c]?.formula || cells[c]?.value || ""}`).join(", ")}`;
              }).join("\n"),
            });
          }
        }
        if (Array.isArray(deps.slideDeckState) && deps.slideDeckState.length > 0) {
          tabs.push({
            id: "tab-slide",
            title: "슬라이드",
            module: "SLIDE",
            active: activeMod === "SLIDE",
            summarize: () => deps.slideDeckState.slice(0, 12).map((s, i) => `슬라이드 ${i + 1}: ${String(s?.title || "").trim()}`).join("\n"),
          });
        }
        return tabs;
      };
      mentionsCtrl = host.__CONSORSOFFICE_COPILOT_MENTIONS__?.createMentionController?.({
        document, textarea: inputEl, menuEl: byId("copilot-mention-menu"), chipRowEl: byId("copilot-mention-row"),
        skipKeydownBind: true, getActiveModule, copilotActions, sheetDataStore: deps.sheetDataStore, slideDeckState: deps.slideDeckState,
        invokeIpc, extractOfficeAttachment: extractOfficeAttachmentViaIpc, getOpenTabs,
        onNotify: (t) => setStatusFeedback?.(t),
      }) || null;
      mentionsCtrl?.bind?.();
      composerSlashCtrl = host.__CONSORSOFFICE_COPILOT_INLINE__?.createComposerSlashController?.({
        document, textarea: inputEl, menuEl: byId("copilot-composer-slash-menu"),
      }) || null;
      composerSlashCtrl?.bind?.();
      inlineCtrl = host.__CONSORSOFFICE_COPILOT_INLINE__?.createInlineController?.({
        document, getActiveModule, isModuleSupported, isRunning: () => running || regenerating, copilotActions, selectionCommands: SELECTION_COMMANDS,
        isImeComposing, sheetDataStore: deps.sheetDataStore, slideDeckState: deps.slideDeckState,
        invokeIpc, extractOfficeAttachment: extractOfficeAttachmentViaIpc, getOpenTabs,
        onRunRequest: (req) => { if (!isOpen) setOpen(true); void runTurn(req); },
        onOpenPanelOnly: () => setOpen(true),
        onNotify: (t) => setStatusFeedback?.(t),
      }) || null;
      inlineCtrl?.bind?.();
      const CONTEXT_RECIPE_MAP = Object.freeze({
        official_outline: {
          label: "개조식 변환",
          prompt: "선택한 내용을 공문서 개조식(□, ○, -, ·)으로 변환해 줘",
          stylePreset: "official_outline",
        },
        rewrite: { label: "다시 쓰기", command: "rewrite", prompt: "선택한 내용을 다시 써 줘" },
        summarize: { label: "요약", command: "summarize", prompt: "선택한 내용을 요약해 줘" },
        proofread: { label: "맞춤법 수정", command: "fix_spelling", prompt: "맞춤법을 고쳐 줘" },
        fix_spelling: { label: "맞춤법 수정", command: "fix_spelling", prompt: "맞춤법을 고쳐 줘" },
        formula: { label: "수식 생성", prompt: "선택한 범위에 맞는 수식을 생성해 줘" },
        sheet_formula: { label: "수식 생성", prompt: "선택한 범위에 맞는 수식을 생성해 줘" },
        unmerge_fill: { label: "병합셀 채우기", prompt: "선택한 범위의 병합된 셀을 해제하고 위 값으로 채워 줘" },
        sheet_unmerge_fill: { label: "병합셀 채우기", prompt: "선택한 범위의 병합된 셀을 해제하고 위 값으로 채워 줘" },
        normalize_column: { label: "열 정리", prompt: "선택한 열의 날짜·숫자·공백 형식을 정리해 줘" },
        sheet_normalize: { label: "열 정리", prompt: "선택한 열의 날짜·숫자·공백 형식을 정리해 줘" },
        explain_error: { label: "오류 설명", prompt: "선택한 범위의 수식 오류 원인과 해결 방법을 설명해 줘", mode: "ask" },
        sheet_explain_error: { label: "오류 설명", prompt: "선택한 범위의 수식 오류 원인과 해결 방법을 설명해 줘", mode: "ask" },
      });
      const handleCopilotContextAction = (detail) => {
        if (!detail || typeof detail !== "object") return false;
        const rawAction = String(detail.action || "").trim();
        const rawCmd = String(detail.command || "").trim();
        const mod = String(detail.module || getActiveModule() || "").toUpperCase();
        if (rawAction === "inline_edit" || rawAction === "inline" || rawAction === "copilot-inline") {
          let target = null;
          if (mod === "SHEET" && detail.range) {
            target = { selection: { sheet: detail.sheet || deps.getActiveSheetName?.(), range: String(detail.range) } };
          } else if (Number.isInteger(detail.paragraphIndex)) {
            target = {
              selection: {
                range: `문단 ${detail.paragraphIndex + 1}`,
                paragraphIndex: detail.paragraphIndex,
                paragraphEnd: detail.paragraphIndex,
              },
            };
          }
          return Boolean(inlineCtrl?.openInline?.(target ? { target } : undefined));
        }
        const strippedAction = rawAction.replace(/^copilot-/, "").replaceAll("-", "_");
        const recipe = (rawCmd && Object.hasOwn(CONTEXT_RECIPE_MAP, rawCmd) ? CONTEXT_RECIPE_MAP[rawCmd] : null)
          || (Object.hasOwn(CONTEXT_RECIPE_MAP, rawAction) ? CONTEXT_RECIPE_MAP[rawAction] : null)
          || (Object.hasOwn(CONTEXT_RECIPE_MAP, strippedAction) ? CONTEXT_RECIPE_MAP[strippedAction] : null);
        const prompt = String(detail.prompt || recipe?.prompt || detail.label || recipe?.label || "").trim();
        if (!prompt) return false;
        if (!isOpen) setOpen(true);
        const mode = recipe?.mode || "edit";
        let target = null;
        if (COMMAND_MODULES.has(mod)) {
          target = copilotActions.getCommandTarget?.(mod) || null;
          if (!target && Number.isInteger(detail.paragraphIndex)) {
            target = {
              selection: {
                range: `문단 ${detail.paragraphIndex + 1}`,
                paragraphIndex: detail.paragraphIndex,
                paragraphEnd: detail.paragraphIndex,
              },
            };
          }
        }
        const useCommand = Boolean(recipe?.command && target && COMMAND_MODULES.has(mod));
        if (!modelUi.isConfigured()) {
          if (inputEl) {
            inputEl.value = prompt;
            autoGrowTextarea(inputEl);
            renderWelcome();
            syncComposerControls();
          }
        }
        void runTurn({
          prompt,
          ...(useCommand ? { command: recipe.command } : {}),
          ...(target ? { target } : {}),
          ...(recipe?.stylePreset ? { stylePreset: recipe.stylePreset } : {}),
          mode,
          mod,
        });
        return true;
      };
      document.addEventListener("consorsoffice:copilot-context-action", (ev) => {
        if (handleCopilotContextAction(ev?.detail)) {
          if (ev?.detail && typeof ev.detail === "object") ev.detail.handled = true;
          ev?.preventDefault?.();
        }
      });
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
              const touchedBlocks = [];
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
              if (staged.change.mod === "DOC" || staged.change.mod === "HWP") {
                if (Array.isArray(record?.docBlockDelta?.afterBlocks)) {
                  for (const blk of record.docBlockDelta.afterBlocks) {
                    if (Number.isInteger(blk?.index)) touchedBlocks.push(blk.index);
                  }
                } else if (staged.change.baseBlockTexts) {
                  const editor = byId("doc-editor");
                  const liveBlocks = editor ? docBlocksOfEditor(editor) : [];
                  const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
                  for (const key of Object.keys(staged.change.baseBlockTexts)) {
                    const idx = Number(key);
                    if (!Number.isInteger(idx) || idx < 0) continue;
                    const liveEl = liveBlocks[idx];
                    const liveTxt = liveEl
                      ? (docHtml ? docHtml.serializeBlockForContext(liveEl) : String(liveEl.textContent || ""))
                      : "";
                    if (liveTxt !== String(staged.change.baseBlockTexts[key])) {
                      touchedBlocks.push(idx);
                    }
                  }
                }
              }
              reviewCtrl.detectCollision?.(staged, { liveEpoch: epochAfter, touchedRefs, touchedBlocks });
            }
          }
        },
        (record, epochAfter) => { revisionStore?.retractHumanEdit?.(record, epochAfter); },
      );
      mcpUi?.bind();
      const bindAuditControls = () => {
        const setAuditStatus = (text) => {
          const el = byId("copilot-audit-status");
          if (!el) return;
          const clean = String(text || "").trim();
          el.textContent = clean;
          el.hidden = !clean;
        };
        setAuditStatus("");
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
      const bindR2DialogControls = () => {
        const planSelect = byId("copilot-plan-mode-select");
        if (planSelect && planModeCtrl) {
          planSelect.value = planModeCtrl.getMode();
          planSelect.addEventListener("change", () => {
            planModeCtrl.setMode(planSelect.value);
          });
        }
        const setThreadsStatus = (text) => {
          const el = byId("copilot-threads-status");
          if (!el) return;
          el.textContent = String(text || "").trim();
          el.hidden = !el.textContent;
        };
        setThreadsStatus("");
        byId("btn-copilot-threads-export")?.addEventListener("click", async () => {
          const json = threadCtrl?.exportJson?.();
          if (!json) {
            setThreadsStatus("내보낼 대화 없음");
            return;
          }
          const clipboard = document.defaultView?.navigator?.clipboard;
          try {
            if (clipboard?.writeText) await clipboard.writeText(json);
            setThreadsStatus("대화 JSON 복사 완료");
            setStatusFeedback?.("대화 JSON을 복사했습니다");
          } catch {
            setThreadsStatus("복사 실패");
          }
        });
        byId("btn-copilot-threads-import")?.addEventListener("click", async () => {
          const clipboard = document.defaultView?.navigator?.clipboard;
          let raw = "";
          try {
            if (clipboard?.readText) raw = await clipboard.readText();
          } catch {
            raw = "";
          }
          if (!raw) {
            setThreadsStatus("클립보드 비어 있음");
            return;
          }
          const res = threadCtrl?.importJson?.(raw);
          if (res?.ok) {
            setThreadsStatus(`가져오기 완료 (${res.importedCount}건)`);
            setStatusFeedback?.(`대화 ${res.importedCount}건을 가져왔습니다`);
          } else {
            setThreadsStatus(String(res?.error || "가져오기 실패"));
          }
        });
        const setSkillStatus = (text) => {
          const el = byId("copilot-skill-status");
          if (!el) return;
          el.textContent = String(text || "").trim();
          el.hidden = !el.textContent;
        };
        const count = skillsStore?.listCustom?.().length || 0;
        setSkillStatus(count > 0 ? `사용자 스킬 ${count}개` : "");
        byId("btn-copilot-skill-save")?.addEventListener("click", () => {
          if (!skillsStore) return;
          const name = String(byId("copilot-skill-name")?.value || "").trim();
          const triggersRaw = String(byId("copilot-skill-triggers")?.value || "").trim();
          const prompt = String(byId("copilot-skill-prompt")?.value || "").trim();
          const triggers = triggersRaw.split(",").map((s) => s.trim()).filter(Boolean);
          if (!name || triggers.length === 0 || !prompt) {
            setSkillStatus("이름·키워드·규칙 필요");
            return;
          }
          const id = "custom-" + name.toLowerCase().replace(/[^a-z0-9\uAC00-\uD7A3]+/g, "-").slice(0, 40);
          const existing = skillsStore.listCustom().filter((s) => s.id !== id);
          const saved = skillsStore.saveCustomSkills([
            ...existing,
            { id, name, modules: ["*"], triggers, prompt },
          ]);
          setSkillStatus(`저장 완료 (${saved.length}개)`);
          setStatusFeedback?.(`사용자 스킬 저장 (${saved.length}개)`);
        });
      };
      const lazyDialogs = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazyDialogs?.onHydrate) {
        lazyDialogs.onHydrate("copilot-model-dialog", () => {
          bindAuditControls();
          bindR2DialogControls();
        }, document);
      } else {
        bindAuditControls();
        bindR2DialogControls();
      }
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
      hwpHost?.onCopilotAction?.((detail) => {
        handleCopilotContextAction({ module: "HWP", ...(detail && typeof detail === "object" ? detail : {}) });
      });
      hwpHost?.onStatus?.((status) => {
        if (status === "ready") syncHwpCopilotChrome(true);
      });
      syncPanelChrome();
    }

    let onSheetSwitchedHandler = null;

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
      onSheetSwitched: (targetSheet) => onSheetSwitchedHandler?.(targetSheet),
      applyDocBlockDelta,
      onDocumentOpened: () => {
        lastModuleForChange = getActiveModule();
        dismissTransientUi();
        sessionAnchor?.resetSession(true);
        taintTracker?.reset?.();
        planModeCtrl?.clearPlan?.();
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
      taintTracker,
      planMode: planModeCtrl,
      scanDraftPii,
      revisions: revisionStore, mcp: mcpUi, ghost: copilotGhost,
    };
  }

  host.__CONSORSOFFICE_CREATE_COPILOT_UI__ = createCopilotUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
