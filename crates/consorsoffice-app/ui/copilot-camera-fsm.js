// ConsorsOffice 코파일럿 7-상태 비탈취 카메라 FSM (No-Focus-Theft Camera FSM).
// 포커스 보호(NoFocusTheft), 유휴 섀도우 청결(CleanIdleShadow), 충돌 무음 수락 차단(NoSilentConflictAccept),
// 유휴 카메라 자유(CameraFreeWhenIdle), 무교착 복귀(NoDeadlock) 5대 불변식을 상태 전이 수준에서 강제한다.

(function (host) {
  "use strict";

  const STATES = Object.freeze({
    IDLE: "IDLE",
    STREAMING: "STREAMING",
    STAGED_REVIEW: "STAGED_REVIEW",
    CONFLICT_REVIEW: "CONFLICT_REVIEW",
  });

  const CAMERA = Object.freeze({
    FREE: "FREE",
    DETACHED_BADGE: "DETACHED_BADGE",
    FOLLOWING: "FOLLOWING",
  });

  const DIRECTIONS = Object.freeze({
    UP: "up",
    DOWN: "down",
    LEFT: "left",
    RIGHT: "right",
  });

  const VALID_DIRECTIONS = new Set([DIRECTIONS.UP, DIRECTIONS.DOWN, DIRECTIONS.LEFT, DIRECTIONS.RIGHT]);
  const VALID_RESOLUTIONS = new Set(["keep_mine", "merge_ai", "discard"]);
  const MAX_TARGET_LABEL_CHARS = 64;

  function normalizeTargetLabel(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    return trimmed.length > MAX_TARGET_LABEL_CHARS ? trimmed.slice(0, MAX_TARGET_LABEL_CHARS) : trimmed;
  }

  function normalizeDirection(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    const key = String(raw).trim().toLowerCase();
    return VALID_DIRECTIONS.has(key) ? key : null;
  }

  function normalizeRev(raw) {
    return Number.isFinite(raw) ? Number(raw) : null;
  }

  function createCameraFsm({ onChange } = {}) {
    let phase = STATES.IDLE;
    let camera = CAMERA.FREE;
    let userFocused = false;
    let aiBaseRev = null;
    let liveRev = null;
    let shadowDirty = false;
    let collision = false;
    let targetLabel = "";
    let targetDirection = null;
    let targetAnchor = null;
    let lastResolution = null;

    const listeners = new Set();
    if (typeof onChange === "function") listeners.add(onChange);

    function getState() {
      return Object.freeze({
        phase,
        camera,
        userFocused,
        aiBaseRev,
        liveRev,
        shadowDirty,
        collision,
        targetLabel,
        targetDirection,
        targetAnchor,
        lastResolution,
      });
    }

    function notify(prevState) {
      const nextState = getState();
      for (const listener of listeners) {
        try {
          listener(nextState, prevState);
        } catch {
          // Subscriber failures must not break FSM invariants.
        }
      }
      return nextState;
    }

    function resetToIdle(resolution = null) {
      phase = STATES.IDLE;
      camera = CAMERA.FREE;
      aiBaseRev = null;
      liveRev = null;
      shadowDirty = false;
      collision = false;
      targetLabel = "";
      targetDirection = null;
      targetAnchor = null;
      lastResolution = resolution;
    }

    function startRun({ aiBaseRev: baseRev, targetLabel: label, targetDirection: direction, targetAnchor: anchor } = {}) {
      if (phase !== STATES.IDLE) return false;
      const prev = getState();
      phase = STATES.STREAMING;
      // Always start in DETACHED_BADGE so starting a run never steals viewport focus.
      camera = CAMERA.DETACHED_BADGE;
      aiBaseRev = normalizeRev(baseRev);
      liveRev = aiBaseRev;
      shadowDirty = true;
      collision = false;
      targetLabel = normalizeTargetLabel(label);
      targetDirection = normalizeDirection(direction);
      targetAnchor = anchor && typeof anchor === "object" ? { ...anchor } : null;
      lastResolution = null;
      notify(prev);
      return true;
    }

    function setUserFocused(focused) {
      const nextFocused = Boolean(focused);
      const mustDetach = nextFocused && camera === CAMERA.FOLLOWING;
      if (nextFocused === userFocused && !mustDetach) return false;
      const prev = getState();
      userFocused = nextFocused;
      // Invariant 1 (NoFocusTheft): focusing the editor immediately detaches FOLLOWING.
      if (userFocused && camera === CAMERA.FOLLOWING) {
        camera = phase === STATES.IDLE ? CAMERA.FREE : CAMERA.DETACHED_BADGE;
      }
      notify(prev);
      return true;
    }

    function clickFollow() {
      if (phase === STATES.IDLE) return false;
      // Invariant 1 (NoFocusTheft): refuse FOLLOWING while the user is actively focused.
      if (userFocused) {
        if (camera === CAMERA.FOLLOWING) {
          const prev = getState();
          camera = CAMERA.DETACHED_BADGE;
          notify(prev);
        }
        return false;
      }
      if (camera === CAMERA.FOLLOWING) return false;
      const prev = getState();
      camera = CAMERA.FOLLOWING;
      notify(prev);
      return true;
    }

    function userInputDetach() {
      if (camera !== CAMERA.FOLLOWING) return false;
      const prev = getState();
      camera = phase === STATES.IDLE ? CAMERA.FREE : CAMERA.DETACHED_BADGE;
      notify(prev);
      return true;
    }

    function updateTarget(arg = {}) {
      // Invariant 4 (CameraFreeWhenIdle): IDLE keeps empty targetLabel and null targetDirection.
      if (phase === STATES.IDLE) return false;
      const rawLabel = arg.targetLabel !== undefined ? arg.targetLabel : arg.label;
      const rawDirection = arg.targetDirection !== undefined ? arg.targetDirection : arg.direction;
      const hasAnchor = Object.hasOwn(arg, "targetAnchor") || Object.hasOwn(arg, "anchor");
      const rawAnchor = arg.targetAnchor !== undefined ? arg.targetAnchor : arg.anchor;
      const nextLabel = rawLabel !== undefined ? normalizeTargetLabel(rawLabel) : targetLabel;
      const nextDirection = rawDirection !== undefined ? normalizeDirection(rawDirection) : targetDirection;
      const nextAnchor = hasAnchor ? (rawAnchor && typeof rawAnchor === "object" ? { ...rawAnchor } : null) : targetAnchor;
      const anchorChanged = hasAnchor && JSON.stringify(nextAnchor) !== JSON.stringify(targetAnchor);
      if (nextLabel === targetLabel && nextDirection === targetDirection && !anchorChanged) return false;
      const prev = getState();
      targetLabel = nextLabel;
      targetDirection = nextDirection;
      targetAnchor = nextAnchor;
      notify(prev);
      return true;
    }

    function detectCollision({ liveRev: nextLiveRev } = {}) {
      // Invariant 2 (CleanIdleShadow): IDLE never holds a dirty collision flag.
      if (phase === STATES.IDLE) return false;
      const hasRevArg = nextLiveRev !== undefined;
      const normalizedLive = hasRevArg ? normalizeRev(nextLiveRev) : null;
      if (hasRevArg) {
        if (normalizedLive === null) return false;
        if (aiBaseRev !== null && normalizedLive === aiBaseRev) {
          if (liveRev === normalizedLive) return false;
          const prev = getState();
          liveRev = normalizedLive;
          notify(prev);
          return false;
        }
      }
      const alreadyCollided = collision && (phase === STATES.CONFLICT_REVIEW || phase === STATES.STREAMING);
      const revChanged = hasRevArg && normalizedLive !== liveRev;
      if (alreadyCollided && !revChanged) return false;
      const prev = getState();
      if (hasRevArg) liveRev = normalizedLive;
      collision = true;
      // Invariant 3 (NoSilentConflictAccept): STAGED_REVIEW escalates immediately to CONFLICT_REVIEW.
      if (phase === STATES.STAGED_REVIEW) {
        phase = STATES.CONFLICT_REVIEW;
      }
      if (userFocused && camera === CAMERA.FOLLOWING) {
        camera = CAMERA.DETACHED_BADGE;
      }
      notify(prev);
      return true;
    }

    function completeStaging({ hasConflict = false } = {}) {
      if (phase !== STATES.STREAMING) return false;
      const prev = getState();
      if (Boolean(hasConflict)) collision = true;
      // Invariant 3 (NoSilentConflictAccept): any detected or reported collision enters CONFLICT_REVIEW.
      phase = collision ? STATES.CONFLICT_REVIEW : STATES.STAGED_REVIEW;
      if (userFocused && camera === CAMERA.FOLLOWING) {
        camera = CAMERA.DETACHED_BADGE;
      }
      notify(prev);
      return true;
    }

    function accept() {
      // Invariant 3 (NoSilentConflictAccept): never accept while collision is latched or outside STAGED_REVIEW.
      if (phase !== STATES.STAGED_REVIEW || collision) return false;
      const prev = getState();
      resetToIdle(null);
      notify(prev);
      return true;
    }

    function resolveConflict(action) {
      if (phase !== STATES.CONFLICT_REVIEW) return false;
      const normalized = typeof action === "string" ? action.trim() : "";
      if (!VALID_RESOLUTIONS.has(normalized)) return false;
      const prev = getState();
      resetToIdle(normalized);
      notify(prev);
      return true;
    }

    function cancel() {
      if (phase === STATES.IDLE) {
        // Ensure clean idle invariants even if queried defensively.
        if (camera !== CAMERA.FREE || shadowDirty || collision || targetLabel !== "" || targetDirection !== null) {
          const prev = getState();
          resetToIdle(null);
          notify(prev);
          return true;
        }
        return false;
      }
      const prev = getState();
      resetToIdle(null);
      notify(prev);
      return true;
    }

    function canAutoScroll() {
      return camera === CAMERA.FOLLOWING && !userFocused && phase !== STATES.IDLE;
    }

    function subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }

    return {
      getState,
      startRun,
      setUserFocused,
      clickFollow,
      userInputDetach,
      completeStaging,
      detectCollision,
      resolveConflict,
      accept,
      cancel,
      updateTarget,
      canAutoScroll,
      subscribe,
    };
  }

  host.__CONSORSOFFICE_COPILOT_CAMERA_FSM__ = Object.freeze({
    STATES,
    CAMERA,
    DIRECTIONS,
    createCameraFsm,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
