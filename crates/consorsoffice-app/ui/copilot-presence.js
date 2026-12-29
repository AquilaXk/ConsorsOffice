// ConsorsOffice 코파일럿 에이전트 Presence 상태 기계 및 배지 컨트롤러 (PD-534).
// 코파일럿은 사람 협업자가 아닌 AI 에이전트로 명시적으로 표시한다(이름표 '코파일럿', 전용 색, 상태 '읽는 중'/'고치는 중'/'검토 중', 작업 완료 시 퇴장 연출).

(function (host) {
  "use strict";

  const ACTOR = "copilot";
  const LABEL = "코파일럿";
  const EXIT_DURATION_MS = 220;
  const TICKER_INTERVAL_MS = 250;
  const MAX_TICKER_LABEL_CHARS = 120;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const STATES = Object.freeze({
    IDLE: "idle",
    READING: "reading",
    EDITING: "editing",
    REVIEWING: "reviewing",
    CONFLICT_REVIEW: "conflict_review",
    EXITING: "exiting",
  });

  const STATE_LABELS = Object.freeze({
    reading: "읽는 중",
    editing: "고치는 중",
    reviewing: "검토 중",
    conflict_review: "충돌 검토",
  });

  const DIRECTION_ICON_NAMES = Object.freeze({
    up: "arrow-up",
    down: "arrow-down",
    left: "arrow-left",
    right: "arrow-right",
  });

  const FALLBACK_ICON_PATHS = Object.freeze({
    "arrow-up": ["M12 19.5V4.5", "M6 11L12 4.5L18 11"],
    "arrow-down": ["M12 4.5V19.5", "M6 13L12 19.5L18 13"],
    "arrow-left": ["M19 12H5", "M11 18l-6-6 6-6"],
    "arrow-right": ["M4.5 12H19.5", "M13 6L19.5 12L13 18"],
    "circle-alert": ["M12 2.5a9.5 9.5 0 1 0 0 19a9.5 9.5 0 1 0 0-19", "M12 7.5V13", "M12 16.5H12.01"],
  });

  const ACTIVE_STATES = new Set([STATES.READING, STATES.EDITING, STATES.REVIEWING, STATES.CONFLICT_REVIEW]);

  function renderSvgIcon(doc, target, iconName) {
    if (!doc || !target) return;
    if (!iconName) {
      target.replaceChildren?.();
      target.hidden = true;
      return;
    }
    target.hidden = false;
    const icons = host.__CONSORSOFFICE_ICONS__;
    if (icons && typeof icons.setIcon === "function" && (!icons.hasIcon || icons.hasIcon(iconName))) {
      icons.setIcon(doc, target, iconName);
      return;
    }
    const paths = FALLBACK_ICON_PATHS[iconName];
    if (!paths) {
      target.replaceChildren?.();
      target.hidden = true;
      return;
    }
    const make = typeof doc.createElementNS === "function"
      ? (tag) => doc.createElementNS(SVG_NS, tag)
      : (tag) => doc.createElement(tag);
    const svg = make("svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.75");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", "eo-icon");
    for (const d of paths) {
      const p = make("path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    }
    target.dataset.icon = iconName;
    target.replaceChildren?.(svg);
  }

  function labelForState(state) {
    return Object.hasOwn(STATE_LABELS, state) ? STATE_LABELS[state] : "";
  }

  function isActiveState(state) {
    return ACTIVE_STATES.has(state);
  }

  function createCopilotPresence({
    document,
    win = host,
    now,
    isReducedMotion = () => Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches),
    setTimeoutFn,
    clearTimeoutFn,
    exitDurationMs = EXIT_DURATION_MS,
    onStateChange,
  } = {}) {
    const clock = now || (() => (win?.performance?.now ? win.performance.now() : Date.now()));
    const scheduleTimer = setTimeoutFn || ((fn, ms) => (win?.setTimeout || globalThis.setTimeout)(fn, ms));
    const cancelTimer = clearTimeoutFn || ((id) => (win?.clearTimeout || globalThis.clearTimeout)(id));

    let state = STATES.IDLE;
    let exitTimerId = null;
    let exitResolvers = [];
    let attachedCursor = null;

    // 4Hz ticker throttling state (max 1 visible DOM text update per 250ms; aria-live only on completed).
    let lastTickerMs = -Infinity;
    let tickerTimerId = null;
    let pendingTickerLabel = null;
    let lastTickerText = "";
    let lastLiveText = "";

    // Camera FSM binding cleanup handle.
    let activeFsmUnbind = null;

    function pillEl() {
      return document?.getElementById?.("eo-copilot-presence-pill") || null;
    }

    function clearExitTimer() {
      if (exitTimerId !== null) {
        cancelTimer(exitTimerId);
        exitTimerId = null;
      }
    }

    function clearTickerTimer() {
      if (tickerTimerId !== null) {
        cancelTimer(tickerTimerId);
        tickerTimerId = null;
      }
      pendingTickerLabel = null;
    }

    function ensureTickerNode() {
      const existing = document?.getElementById?.("eo-copilot-presence-ticker");
      if (existing) return existing;
      const pill = pillEl();
      if (!pill || !document?.createElement) return null;
      // Keep the pill non-live so 4Hz mid-stream ticker ticks are never announced;
      // completion announces once through the sibling `#eo-copilot-presence-live` region.
      if (pill.getAttribute?.("aria-live") === "polite") {
        pill.removeAttribute?.("aria-live");
      }
      if (pill.getAttribute?.("role") === "status") {
        pill.removeAttribute?.("role");
      }
      const node = document.createElement("span");
      node.id = "eo-copilot-presence-ticker";
      node.className = "eo-copilot-presence-ticker";
      node.hidden = true;
      pill.appendChild(node);
      return node;
    }

    function ensureLiveNode() {
      const existing = document?.getElementById?.("eo-copilot-presence-live");
      if (existing) return existing;
      if (!document?.createElement) return null;
      const container = pillEl()?.parentElement || document.body || document.documentElement;
      if (!container) return null;
      const node = document.createElement("span");
      node.id = "eo-copilot-presence-live";
      node.className = "eo-copilot-presence-live sr-only";
      node.setAttribute("role", "status");
      node.setAttribute("aria-live", "polite");
      node.textContent = "";
      container.appendChild(node);
      return node;
    }

    function writeTickerDom(text) {
      lastTickerText = text;
      const node = ensureTickerNode();
      if (!node) return;
      node.textContent = text;
      node.hidden = !text;
    }

    function writeLiveDom(text) {
      lastLiveText = text;
      const node = ensureLiveNode();
      if (!node) return;
      node.textContent = text;
    }

    function pushTicker(phaseLabel, { completed = false } = {}) {
      const raw = typeof phaseLabel === "string" ? phaseLabel.trim() : "";
      const clean = raw.length > MAX_TICKER_LABEL_CHARS ? raw.slice(0, MAX_TICKER_LABEL_CHARS) : raw;
      ensureLiveNode();
      const nowMs = clock();
      const elapsed = nowMs - lastTickerMs;
      if (completed) {
        clearTickerTimer();
        lastTickerMs = nowMs;
        writeTickerDom(clean);
        writeLiveDom(clean);
        return true;
      }
      if (elapsed >= TICKER_INTERVAL_MS) {
        clearTickerTimer();
        lastTickerMs = nowMs;
        writeTickerDom(clean);
        return true;
      }
      pendingTickerLabel = clean;
      if (tickerTimerId === null) {
        const delay = Math.max(1, TICKER_INTERVAL_MS - elapsed);
        tickerTimerId = scheduleTimer(() => {
          tickerTimerId = null;
          const queued = pendingTickerLabel;
          pendingTickerLabel = null;
          if (queued === null) return;
          lastTickerMs = clock();
          writeTickerDom(queued);
        }, delay);
      }
      return false;
    }

    function unbindCameraFsm() {
      if (typeof activeFsmUnbind === "function") {
        const fn = activeFsmUnbind;
        activeFsmUnbind = null;
        fn();
      }
    }

    function bindCameraFsm(fsm, { onFollowClick, onJumpConflict, win: optWin, document: optDoc, reviewLayer } = {}) {
      unbindCameraFsm();
      if (!fsm || typeof fsm.getState !== "function") return () => {};
      const targetDoc = optDoc || document;
      const targetWin = optWin || win;
      let hostLayer = reviewLayer || attachedCursor?.ensureReviewLayer?.() || targetDoc?.getElementById?.("eo-copilot-review-bar-layer") || null;
      let createdReviewLayer = false;
      if (!hostLayer && targetDoc?.createElement) {
        hostLayer = targetDoc.createElement("div");
        hostLayer.id = "eo-copilot-review-bar-layer";
        hostLayer.className = "eo-copilot-review-bar-layer";
        hostLayer.style.setProperty("pointer-events", "none");
        (targetDoc.body || targetDoc.documentElement)?.appendChild?.(hostLayer);
        createdReviewLayer = true;
      }
      hostLayer?.removeAttribute?.("aria-hidden");
      if (hostLayer?.querySelectorAll) {
        for (const stale of hostLayer.querySelectorAll(".eo-copilot-camera-badge")) {
          stale.remove?.();
        }
      }

      const badge = targetDoc?.createElement ? targetDoc.createElement("div") : null;
      let dirEl = null;
      let targetEl = null;
      let followBtn = null;
      if (badge) {
        badge.className = "eo-copilot-camera-badge";
        badge.setAttribute("role", "group");
        badge.setAttribute("aria-label", "AI 작업 위치");
        badge.style.setProperty("pointer-events", "auto");
        badge.hidden = true;

        dirEl = targetDoc.createElement("span");
        dirEl.className = "eo-copilot-camera-dir";
        dirEl.setAttribute("aria-hidden", "true");
        dirEl.hidden = true;

        targetEl = targetDoc.createElement("span");
        targetEl.className = "eo-copilot-camera-target";
        targetEl.hidden = true;

        followBtn = targetDoc.createElement("button");
        followBtn.type = "button";
        followBtn.className = "eo-copilot-follow-btn";
        followBtn.textContent = "AI 따라가기";
        followBtn.setAttribute("aria-pressed", "false");

        badge.appendChild(dirEl);
        badge.appendChild(targetEl);
        badge.appendChild(followBtn);
        hostLayer?.appendChild?.(badge);
      }

      function syncCameraTopLayer(visible) {
        if (!hostLayer) return;
        if (visible) {
          if (hostLayer.dataset) hostLayer.dataset.cameraBadgeVisible = "true";
          if (typeof hostLayer.showPopover === "function") {
            try {
              if (!hostLayer.hasAttribute?.("popover")) hostLayer.setAttribute("popover", "manual");
              hostLayer.showPopover();
            } catch {
              hostLayer.removeAttribute?.("popover");
              if (hostLayer.dataset) delete hostLayer.dataset.cameraBadgeVisible;
            }
          }
          return;
        }
        if (hostLayer.dataset) delete hostLayer.dataset.cameraBadgeVisible;
        const auditVisible = hostLayer.dataset?.auditBarVisible === "true"
          || Boolean(hostLayer.querySelector?.("#eo-copilot-audit-bar:not([hidden])"));
        if (!auditVisible && typeof hostLayer.hidePopover === "function") {
          try {
            hostLayer.hidePopover();
          } catch {
            // 이미 닫혀 있다.
          }
        }
      }

      function positionCameraBadge() {
        if (!badge?.style?.setProperty) return;
        const shell = targetDoc?.getElementById?.("eo-copilot-shell");
        let shellWidth = 0;
        if (shell && !shell.hidden) {
          const rectW = Number(shell.getBoundingClientRect?.().width) || 0;
          shellWidth = Number(shell.offsetWidth) || rectW || 0;
        }
        const rightPx = Math.round(Math.max(0, shellWidth) + 16);
        badge.style.setProperty("right", `${rightPx}px`);
      }

      function renderCameraBadge() {
        if (!badge) return;
        const cur = fsm.getState();
        const visible = cur.phase !== "IDLE" && (cur.camera === "DETACHED_BADGE" || cur.camera === "FOLLOWING");
        badge.hidden = !visible;
        badge.dataset.phase = cur.phase || "IDLE";
        badge.dataset.cameraState = cur.camera || "FREE";
        badge.dataset.direction = cur.targetDirection || "";
        syncCameraTopLayer(visible);
        if (!visible) return;
        positionCameraBadge();

        const iconName = cur.targetDirection && Object.hasOwn(DIRECTION_ICON_NAMES, cur.targetDirection)
          ? DIRECTION_ICON_NAMES[cur.targetDirection]
          : (cur.phase === "CONFLICT_REVIEW" ? "circle-alert" : "");
        renderSvgIcon(targetDoc, dirEl, iconName);

        const labelText = cur.targetLabel || "";
        targetEl.textContent = labelText;
        targetEl.hidden = !labelText;

        const following = cur.camera === "FOLLOWING";
        followBtn.textContent = following ? "추적 중" : "AI 따라가기";
        followBtn.setAttribute("aria-pressed", following ? "true" : "false");
        followBtn.dataset.cameraState = cur.camera;
      }

      const onFollowBtnClick = () => {
        const cur = fsm.getState();
        if (cur.phase === "CONFLICT_REVIEW" && typeof onJumpConflict === "function") {
          onJumpConflict(cur);
        }
        const followed = fsm.clickFollow();
        onFollowClick?.(fsm.getState(), followed);
        renderCameraBadge();
      };
      followBtn?.addEventListener?.("click", onFollowBtnClick);

      // Synchronous 0ms detach on the very first user scroll/touch/key input while FOLLOWING.
      const onUserInput = () => {
        const cur = fsm.getState();
        if (cur && cur.camera === "FOLLOWING") {
          fsm.userInputDetach();
          renderCameraBadge();
        }
      };
      const listenerOpts = { capture: true, passive: true };
      const targets = [];
      if (targetWin && typeof targetWin.addEventListener === "function") targets.push(targetWin);
      if (targetDoc && targetDoc !== targetWin && typeof targetDoc.addEventListener === "function") targets.push(targetDoc);
      for (const t of targets) {
        t.addEventListener("wheel", onUserInput, listenerOpts);
        t.addEventListener("touchstart", onUserInput, listenerOpts);
        t.addEventListener("keydown", onUserInput, listenerOpts);
      }

      const onResize = () => {
        if (badge && !badge.hidden) positionCameraBadge();
      };
      targetWin?.addEventListener?.("resize", onResize);

      const unsubFsm = typeof fsm.subscribe === "function" ? fsm.subscribe(() => renderCameraBadge()) : null;
      renderCameraBadge();

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        followBtn?.removeEventListener?.("click", onFollowBtnClick);
        targetWin?.removeEventListener?.("resize", onResize);
        for (const t of targets) {
          t.removeEventListener?.("wheel", onUserInput, listenerOpts);
          t.removeEventListener?.("touchstart", onUserInput, listenerOpts);
          t.removeEventListener?.("keydown", onUserInput, listenerOpts);
        }
        unsubFsm?.();
        syncCameraTopLayer(false);
        badge?.remove?.();
        if (createdReviewLayer) hostLayer?.remove?.();
      };
      activeFsmUnbind = cleanup;
      return cleanup;
    }

    function flushExitResolvers(completed) {
      const list = exitResolvers.splice(0);
      for (const resolve of list) resolve(completed);
    }

    function renderPill() {
      const pill = pillEl();
      if (!pill) return;
      pill.dataset.presenceActor = ACTOR;
      pill.dataset.presenceState = state;
      pill.classList.toggle("is-exiting", state === STATES.EXITING);
      const visible = state !== STATES.IDLE;
      pill.hidden = !visible;
      const nameNode = pill.querySelector?.(".eo-copilot-presence-name");
      if (nameNode) nameNode.textContent = LABEL;
      const stateNode = pill.querySelector?.(".eo-copilot-presence-state");
      if (stateNode) {
        const text = labelForState(state);
        stateNode.textContent = text;
        stateNode.hidden = !text;
      }
    }

    function syncCursor() {
      if (!attachedCursor || typeof attachedCursor.setStatus !== "function") return;
      if (isActiveState(state)) attachedCursor.setStatus(state);
      else if (state === STATES.IDLE) attachedCursor.setStatus(null);
    }

    function commitState(next) {
      if (state === next) {
        renderPill();
        syncCursor();
        return;
      }
      state = next;
      renderPill();
      syncCursor();
      onStateChange?.(state);
    }

    function setState(nextState) {
      const normalized = String(nextState || STATES.IDLE);
      if (normalized === STATES.IDLE) {
        clearExitTimer();
        flushExitResolvers(false);
        commitState(STATES.IDLE);
        return;
      }
      if (!ACTIVE_STATES.has(normalized)) return;
      clearExitTimer();
      flushExitResolvers(false);
      commitState(normalized);
    }

    function exit({ immediate = false } = {}) {
      if (state === STATES.IDLE) return Promise.resolve(true);
      const reduced = Boolean(immediate || isReducedMotion?.() || exitDurationMs <= 0);
      if (reduced) {
        clearExitTimer();
        commitState(STATES.IDLE);
        flushExitResolvers(true);
        return Promise.resolve(true);
      }
      if (state === STATES.EXITING) {
        return new Promise((resolve) => exitResolvers.push(resolve));
      }
      clearExitTimer();
      commitState(STATES.EXITING);
      return new Promise((resolve) => {
        exitResolvers.push(resolve);
        exitTimerId = scheduleTimer(() => {
          exitTimerId = null;
          if (state === STATES.EXITING) commitState(STATES.IDLE);
          flushExitResolvers(true);
        }, exitDurationMs);
      });
    }

    function attachCursor(cursor) {
      attachedCursor = cursor || null;
      syncCursor();
    }

    function detachCursor(cursor) {
      if (!cursor || attachedCursor === cursor) attachedCursor = null;
    }

    function reset() {
      clearExitTimer();
      clearTickerTimer();
      unbindCameraFsm();
      flushExitResolvers(false);
      attachedCursor = null;
      lastTickerMs = -Infinity;
      lastTickerText = "";
      lastLiveText = "";
      commitState(STATES.IDLE);
    }

    renderPill();

    const controller = {
      getState: () => state,
      getLabel: () => labelForState(state),
      isActive: () => isActiveState(state),
      setState,
      exit,
      attachCursor,
      detachCursor,
      bindCameraFsm,
      unbindCameraFsm,
      pushTicker,
      getTickerText: () => lastTickerText,
      getLiveAnnouncement: () => lastLiveText,
      reset,
      destroy: reset,
    };

    return controller;
  }

  // 테스트·진단용으로 마지막 등록된 인스턴스 상태를 갱신할 수 있는 전역 훅.
  let activeInstance = null;
  function registerActivePresence(instance) {
    activeInstance = instance || null;
  }
  function setGlobalState(nextState) {
    activeInstance?.setState?.(nextState);
  }

  host.__CONSORSOFFICE_COPILOT_PRESENCE__ = Object.freeze({
    ACTOR,
    LABEL,
    STATES,
    STATE_LABELS,
    EXIT_DURATION_MS,
    TICKER_INTERVAL_MS,
    labelForState,
    isActiveState,
    createCopilotPresence,
    registerActivePresence,
    setGlobalState,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
