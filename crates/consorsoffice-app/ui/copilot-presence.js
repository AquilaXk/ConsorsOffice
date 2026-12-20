// ConsorsOffice 코파일럿 에이전트 Presence 상태 기계 및 배지 컨트롤러 (PD-534).
// 코파일럿은 사람 협업자가 아닌 AI 에이전트로 명시적으로 표시한다(이름표 '코파일럿', 전용 색, 상태 '읽는 중'/'고치는 중'/'검토 중', 작업 완료 시 퇴장 연출).

(function (host) {
  "use strict";

  const ACTOR = "copilot";
  const LABEL = "코파일럿";
  const EXIT_DURATION_MS = 220;

  const STATES = Object.freeze({
    IDLE: "idle",
    READING: "reading",
    EDITING: "editing",
    REVIEWING: "reviewing",
    EXITING: "exiting",
  });

  const STATE_LABELS = Object.freeze({
    reading: "읽는 중",
    editing: "고치는 중",
    reviewing: "검토 중",
  });

  const ACTIVE_STATES = new Set([STATES.READING, STATES.EDITING, STATES.REVIEWING]);

  function labelForState(state) {
    return Object.hasOwn(STATE_LABELS, state) ? STATE_LABELS[state] : "";
  }

  function isActiveState(state) {
    return ACTIVE_STATES.has(state);
  }

  function createCopilotPresence({
    document,
    win = host,
    isReducedMotion = () => Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches),
    setTimeoutFn,
    clearTimeoutFn,
    exitDurationMs = EXIT_DURATION_MS,
    onStateChange,
  } = {}) {
    const scheduleTimer = setTimeoutFn || ((fn, ms) => (win?.setTimeout || globalThis.setTimeout)(fn, ms));
    const cancelTimer = clearTimeoutFn || ((id) => (win?.clearTimeout || globalThis.clearTimeout)(id));

    let state = STATES.IDLE;
    let exitTimerId = null;
    let exitResolvers = [];
    let attachedCursor = null;

    function pillEl() {
      return document?.getElementById?.("eo-copilot-presence-pill") || null;
    }

    function clearExitTimer() {
      if (exitTimerId !== null) {
        cancelTimer(exitTimerId);
        exitTimerId = null;
      }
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
      flushExitResolvers(false);
      attachedCursor = null;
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
      reset,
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
    labelForState,
    isActiveState,
    createCopilotPresence,
    registerActivePresence,
    setGlobalState,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
