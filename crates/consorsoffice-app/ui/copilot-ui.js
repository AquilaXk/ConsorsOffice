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
    const ALLOWED_DOC_BLOCK_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "blockquote", "pre", "div"]);
    const buildBlockFromSpec = (spec) => {
      if (!spec) return null;
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      if (typeof utils?.restoreDomChildren === "function") {
        const tmp = document.createElement("div");
        utils.restoreDomChildren(tmp, [spec], document);
        if (tmp.firstChild) return tmp.firstChild;
      }
      const rawTag = String(spec.tag || "p").toLowerCase();
      const safeTag = ALLOWED_DOC_BLOCK_TAGS.has(rawTag) ? rawTag : "p";
      const el = document.createElement(safeTag);
      const txt = Array.isArray(spec.children) ? spec.children.map((c) => String(c?.v ?? "")).join("") : String(spec.v ?? "");
      el.textContent = txt;
      return el;
    };
    const serializeBlockSpec = (el) => {
      if (!el) return null;
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      if (typeof utils?.serializeDomChildren === "function" && typeof el.cloneNode === "function") {
        const tmp = document.createElement("div");
        tmp.appendChild(el.cloneNode(true));
        const list = utils.serializeDomChildren(tmp);
        if (list.length > 0) return list[0];
      }
      return { t: "el", tag: String(el.tagName || "p").toLowerCase(), children: [{ t: "text", v: String(el.textContent || "") }] };
    };
    const applyDocBlockDelta = async (targetPatch) => {
      const editor = document.getElementById("doc-editor");
      if (!editor || !Array.isArray(targetPatch?.afterBlocks)) return { ok: false, reason: "문서 편집 영역을 찾을 수 없습니다." };
      const blocks = docBlocksOfEditor(editor);
      const beforeBlocks = [];
      const sorted = [...targetPatch.afterBlocks].sort((a, b) => a.index - b.index);
      for (const item of sorted) {
        const cur = item.index < blocks.length ? blocks[item.index] : null;
        beforeBlocks.push({ index: item.index, node: cur ? serializeBlockSpec(cur) : null });
      }
      // Apply deletions in descending order and replacements/appends in ascending order.
      const toRemove = sorted.filter((it) => it.node === null || it.node === undefined).sort((a, b) => b.index - a.index);
      const toWrite = sorted.filter((it) => it.node !== null && it.node !== undefined);
      for (const item of toRemove) {
        const live = docBlocksOfEditor(editor);
        if (item.index < live.length) live[item.index]?.remove?.();
      }
      for (const item of toWrite) {
        const live = docBlocksOfEditor(editor);
        const built = buildBlockFromSpec(item.node);
        if (!built) continue;
        if (item.index < live.length && live[item.index]) {
          editor.insertBefore(built, live[item.index]);
          live[item.index].remove?.();
        } else {
          editor.appendChild(built);
        }
      }
      deps.getWorkspacePanels?.()?.saveActiveDocTabState?.();
      deps.getWorkspacePanels?.()?.computeSmartStats?.();
      deps.getWorkspacePanels?.()?.renderModuleOutline?.(targetPatch.module || "DOC");
      return { ok: true, beforeBlocks };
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
      onChange: () => revisionsPanel?.render(),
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
        if (typeof dlg.close === "function") dlg.close();
        else dlg.open = false;
        resolve(decision);
      };
      const onOnce = () => finish({ approved: true, scope: "once" });
      const onSession = () => finish({ approved: true, scope: "session" });
      const onPersist = () => finish({ approved: true, scope: "persist" });
      const onDeny = () => finish({ approved: false, scope: "once" });

      onceBtn?.addEventListener?.("click", onOnce);
      sessionBtn?.addEventListener?.("click", onSession);
      persistBtn?.addEventListener?.("click", onPersist);
      denyBtn?.addEventListener?.("click", onDeny);
      closeBtn?.addEventListener?.("click", onDeny);
      dlg.addEventListener?.("cancel", onDeny);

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
    const ensureTelemetryCursor = () => {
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
    const cleanupTelemetryCursor = ({ immediate = false } = {}) => {
      const cur = telemetryCursor;
      telemetryCursor = null;
      if (!cur) return;
      if (activeCursorInstance === cur) activeCursorInstance = null;
      presence?.detachCursor?.(cur);
      if (immediate || isReducedMotion()) {
        cur.hide?.();
        cur.destroy?.();
      } else {
        void cur.exit?.({ reducedMotion: isReducedMotion() });
      }
    };
    const resolveTelemetryTarget = (mod, ev = {}) => {
      const label = String(ev.cursorTarget || ev.affectedBounds || ev.phaseLabel || "").trim();
      let rect = null;
      let anchor = null;
      if (mod === "DOC") {
        const idx = Number.isInteger(Number(ev.paragraphIndex ?? ev.startIndex))
          ? Math.max(0, Number(ev.paragraphIndex ?? ev.startIndex))
          : null;
        const editor = byId("doc-editor");
        const blocks = docBlocksOfEditor(editor);
        const el = idx !== null ? blocks[Math.min(blocks.length - 1, idx)] : blocks[0];
        rect = screenRectSafe(el) || screenRectSafe(editor);
        if (idx !== null) anchor = { module: "DOC", paragraphIndex: idx, label: label || `문단 ${idx + 1}` };
      } else if (mod === "SHEET") {
        const sheet = String(ev.sheet || deps.getActiveSheetName?.() || "");
        const rawRange = String(ev.range || ev.affectedBounds || ev.cursorTarget || "").trim().toUpperCase().replace(/^[^!]+!/, "");
        const firstCoord = rawRange.split(":")[0] || "";
        if (firstCoord && /^[A-Z]+\d+$/.test(firstCoord)) {
          const td = document.querySelector?.(`#sheet-grid td[data-cell="${firstCoord}"]`);
          rect = screenRectSafe(td);
          if (!rect) {
            const p = host.__CONSORSOFFICE_SHEET_REFS__?.parseRef?.(firstCoord);
            const ov = deps.getSheetController?.()?.getCanvasOverlay?.();
            const cellBox = p && ov?.getCellRect ? ov.getCellRect(p.row, p.col) : null;
            const vpRect = screenRectSafe(byId("sheet-viewport"));
            if (cellBox && vpRect) {
              rect = {
                left: vpRect.left + cellBox.x,
                top: vpRect.top + cellBox.y,
                width: cellBox.width,
                height: cellBox.height,
                right: vpRect.left + cellBox.x + cellBox.width,
                bottom: vpRect.top + cellBox.y + cellBox.height,
              };
            }
          }
          anchor = { module: "SHEET", sheet, range: rawRange || firstCoord, label: label || rawRange || firstCoord };
        }
        if (!rect) rect = screenRectSafe(byId("sheet-viewport"));
      } else if (mod === "SLIDE") {
        const idx = Number.isInteger(Number(ev.slideIndex)) ? Math.max(0, Number(ev.slideIndex)) : (deps.getActiveSlideIndex?.() ?? 0);
        rect = screenRectSafe(byId("slide-stage-box"));
        anchor = { module: "SLIDE", slideIndex: idx, label: label || `슬라이드 ${idx + 1}` };
      } else if (mod === "HWP") {
        const idx = Number.isInteger(Number(ev.paragraphIndex ?? ev.startIndex))
          ? Math.max(0, Number(ev.paragraphIndex ?? ev.startIndex))
          : 0;
        rect = screenRectSafe(byId("hwp-frame")) || screenRectSafe(byId("pane-hwp"));
        anchor = { module: "HWP", paragraphIndex: idx, label: label || `문단 ${idx + 1}` };
      } else if (mod === "PDF") {
        rect = screenRectSafe(byId("pdf-page-card"));
        if (Number.isInteger(Number(ev.page))) {
          anchor = { module: "PDF", page: Number(ev.page), label: label || `${Number(ev.page)}쪽` };
        }
      }
      const direction = computeOffscreenDirection(rect);
      return { label, rect, direction, anchor };
    };
    const handleTelemetryEvent = (mod, ev = {}) => {
      const target = resolveTelemetryTarget(mod, ev);
      if (target.anchor) activeTelemetryAnchor = target.anchor;
      const statusMap = { thinking: "reading", drafting: "editing", tool_planning: "reading" };
      const presenceState = statusMap[ev.phaseLabel] || "reading";
      cameraFsm?.updateTarget?.({
        label: target.label || ev.phaseLabel || "",
        direction: target.direction,
        anchor: target.anchor || activeTelemetryAnchor,
      });
      if (ev.phaseLabel || target.label) {
        presence?.pushTicker?.(ev.phaseLabel || target.label, { completed: false });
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
        void copilotActions.highlightHwpTarget?.({
          paragraphIndex: target.anchor.paragraphIndex,
          label: target.label || ev.phaseLabel || "",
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

    let draftPiiSummary = null;
    let draftPiiScannedText = "";
    let draftPiiTimer = null;
    let draftPiiSeq = 0;

    function isRemotePiiEgressBlocked() {
      const piiMode = modelUi.getEnterprisePolicy?.()?.piiMode;
      if (piiMode !== "block_egress") return false;
      const provKind = modelUi.currentProviderPayload?.()?.kind || "";
      const provMeta = host.__CONSORSOFFICE_COPILOT_CATALOG__?.getProvider?.(provKind);
      if (provMeta?.isLocal === true) return false;
      return (Number(draftPiiSummary?.total) || 0) > 0;
    }

    function renderPiiShield() {
      const chip = byId("copilot-pii-shield");
      if (!chip) return;
      const piiMode = modelUi.getEnterprisePolicy?.()?.piiMode || "optional";
      const text = formatPiiShieldChip(draftPiiSummary, piiMode);
      chip.textContent = text;
      chip.dataset.piiMode = piiMode;
      chip.hidden = !text;
    }

    async function scanDraftPii(overrideText) {
      const inputEl = byId("copilot-input");
      const raw = String(overrideText !== undefined ? overrideText : (inputEl?.value || "")).trim();
      const seq = ++draftPiiSeq;
      if (!raw || typeof invokeIpc !== "function") {
        draftPiiSummary = null;
        draftPiiScannedText = raw;
        renderPiiShield();
        syncSendButton();
        return null;
      }
      try {
        const res = await invokeIpc("run_smart_assistant", JSON.stringify({ action: "copilot_scan_pii", text: raw }));
        if (seq !== draftPiiSeq) return null;
        const parsed = typeof res === "string" ? JSON.parse(res) : res;
        draftPiiSummary = parsed?.status === "ok" && parsed?.summary ? parsed.summary : null;
        draftPiiScannedText = raw;
      } catch {
        if (seq !== draftPiiSeq) return null;
        draftPiiSummary = null;
        draftPiiScannedText = "";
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
        assistantEntry.piiCategories = res?.piiCategories && typeof res.piiCategories === "object" ? res.piiCategories : null;
        if (!reviewOk) {
          assistantEntry.error = true;
          assistantEntry.reply = (res.review.issues || []).join("; ") || finalReply;
        }
        // Clean up live telemetry cursor before applying/staging edits so instantApply leaves zero cursor layer behind.
        cleanupTelemetryCursor({ immediate: true });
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
          cleanupTelemetryCursor({ immediate: true });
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
        setStatusFeedback?.("개인정보 포함으로 외부 전송이 차단되었습니다");
        return undefined;
      }
      const piiMode = modelUi.getEnterprisePolicy?.()?.piiMode;
      if (piiMode === "block_egress") {
        const provKind = modelUi.currentProviderPayload?.()?.kind || "";
        const isLocalProv = host.__CONSORSOFFICE_COPILOT_CATALOG__?.getProvider?.(provKind)?.isLocal === true;
        if (!isLocalProv) {
          if (draftPiiTimer !== null) {
            (host.clearTimeout || clearTimeout)(draftPiiTimer);
            draftPiiTimer = null;
          }
          if (draftPiiScannedText !== prompt) {
            await scanDraftPii(prompt);
          }
          if (isRemotePiiEgressBlocked()) {
            setStatusFeedback?.("개인정보 포함으로 외부 전송이 차단되었습니다");
            return undefined;
          }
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
      const sheetVp = byId("sheet-viewport");
      if (sheetVp && typeof sheetVp.addEventListener === "function") {
        let lastViewportSyncKey = "";
        sheetVp.addEventListener("scroll", () => {
          if (getActiveModule() !== "SHEET") return;
          const sc = deps.getSheetController?.();
          const vr = sc?.getCanvasOverlay?.()?.getVisibleRowRange?.();
          const sh = deps.getActiveSheetName?.() || "";
          const key = vr ? `${sh}:${vr.r0}:${vr.r1}:${vr.c0}:${vr.c1}` : `${sh}:${sheetVp.scrollTop}:${sheetVp.scrollLeft}`;
          if (key === lastViewportSyncKey) return;
          lastViewportSyncKey = key;
          void copilotActions.syncVisibleSheetViewport?.(vr);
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
