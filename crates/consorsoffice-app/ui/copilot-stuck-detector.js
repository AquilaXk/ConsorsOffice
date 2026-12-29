// 참조 구현:
// - All-Hands-AI/OpenHands (MIT License, Copyright (c) All Hands AI),
//   openhands/sdk/conversation/stuck_detector.py (5종 Stuck 탐지: 동일 Action-Observation 4회, 동일 Action-Error 3회,
//   연속 독백 3회, ABAB 2-상태 진동 6회, 문맥 압축 미감소 반복 루프)
// - anomalyco/opencode (MIT License), packages/core/src/session/processor.ts (DOOM_LOOP_THRESHOLD = 3)
// - cline/cline (Apache-2.0 License), src/core/task/index.ts (consecutiveMistakeCount = 3, 사용자 턴 경계 리셋)
//
// 에이전트 루프 교착(Stuck)·둠루프(Doom-Loop)·연속 실수 서킷 브레이커 (zero-npm, O(1) 해시 링버퍼).

(function (host) {
  "use strict";

  const DOOM_LOOP_THRESHOLD = 3;
  const MAX_CONSECUTIVE_MISTAKES = 3;
  const MAX_WINDOW_EVENTS = 24;
  const MIN_COMPACTION_REDUCTION_RATIO = 0.15;

  const DEFAULT_THRESHOLDS = Object.freeze({
    repeatActionObs: 4,
    repeatActionError: 3,
    monologue: 3,
    ababOscillation: 6,
    compactionNonReduction: 2,
    doomLoop: DOOM_LOOP_THRESHOLD,
    consecutiveMistakes: MAX_CONSECUTIVE_MISTAKES,
  });

  const cmpCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  /** O(N) 결정적 64비트(2x32비트) FNV-1a 해시(16자리 소문자 16진수). */
  function fnv1aHex64(input) {
    const str = String(input ?? "");
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i);
      h1 ^= code & 0xff;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (code >>> 8) ^ (code & 0xff);
      h2 = Math.imul(h2, 0x01000193);
    }
    return ((h1 >>> 0).toString(16).padStart(8, "0")) + ((h2 >>> 0).toString(16).padStart(8, "0"));
  }

  function canonicalizeValue(value, depth = 0) {
    if (depth > 6) return "[depth]";
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value.trim().replace(/\s+/g, " ");
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) {
      return value.slice(0, 64).map((item) => canonicalizeValue(item, depth + 1));
    }
    if (typeof value === "object") {
      const out = {};
      const keys = Object.keys(value).sort(cmpCodeUnits);
      for (const key of keys) {
        if (value[key] === undefined) continue;
        out[key] = canonicalizeValue(value[key], depth + 1);
      }
      return out;
    }
    return String(value);
  }

  function canonicalizeToolCall(tc) {
    if (!tc || typeof tc !== "object") return "invalid";
    const name = String(tc.name || "").trim();
    const compact = host.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;
    if (typeof compact?.normalizeToolKey === "function" && !name.startsWith("mcp__")) {
      return compact.normalizeToolKey(name, tc);
    }
    const clean = {};
    const keys = Object.keys(tc)
      .filter((k) => k !== "name" && k !== "id" && tc[k] !== undefined)
      .sort(cmpCodeUnits);
    for (const k of keys) {
      const v = tc[k];
      if (k === "range" && typeof v === "string") {
        clean[k] = v.trim().toUpperCase();
      } else {
        clean[k] = canonicalizeValue(v, 1);
      }
    }
    return `${name}:${JSON.stringify(clean)}`;
  }

  function hashToolCall(tc) {
    const canonical = canonicalizeToolCall(tc);
    const compact = host.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;
    if (typeof compact?.sha256Hex === "function") {
      return compact.sha256Hex(canonical);
    }
    return fnv1aHex64(canonical);
  }

  function createStuckDetector({ crossTurnToolCounts = null, thresholds = null } = {}) {
    const cfg = {
      ...DEFAULT_THRESHOLDS,
      ...(thresholds && typeof thresholds === "object" ? thresholds : {}),
    };
    const toolCounts = crossTurnToolCounts instanceof Map ? crossTurnToolCounts : new Map();
    const actionObsRing = [];
    const actionErrCounts = new Map();
    const stateRing = [];
    let monologueStreak = 0;
    let compactionNoReduceStreak = 0;
    let consecutiveMistakes = 0;
    let lastVerdict = { stuck: false, code: "", reason: "" };

    function pushRing(ring, value) {
      ring.push(value);
      if (ring.length > MAX_WINDOW_EVENTS) ring.shift();
    }

    function setStuck(code, reason, detail = "") {
      lastVerdict = { stuck: true, code, reason, ...(detail ? { detail } : {}) };
      return lastVerdict;
    }

    function clearOk() {
      lastVerdict = { stuck: false, code: "", reason: "" };
      return lastVerdict;
    }

    function hasTrailingRepeats(ring, count) {
      if (ring.length < count) return false;
      const tail = ring[ring.length - 1];
      for (let i = ring.length - count; i < ring.length - 1; i += 1) {
        if (ring[i] !== tail) return false;
      }
      return true;
    }

    function hasAbabOscillation(ring, minLen) {
      if (ring.length < minLen) return false;
      const start = ring.length - minLen;
      const a = ring[start];
      const b = ring[start + 1];
      if (!a || !b || a === b) return false;
      for (let i = 0; i < minLen; i += 1) {
        const expected = i % 2 === 0 ? a : b;
        if (ring[start + i] !== expected) return false;
      }
      return true;
    }

    function recordState(stateSig) {
      const sig = fnv1aHex64(String(stateSig ?? ""));
      pushRing(stateRing, sig);
      if (hasAbabOscillation(stateRing, cfg.ababOscillation)) {
        return setStuck(
          "abab_oscillation",
          "동일한 두 상태를 번갈아 반복해 루프를 중단했습니다.",
          String(stateSig || "").slice(0, 120),
        );
      }
      return clearOk();
    }

    function recordActionObservation(actionSig, obsSig) {
      monologueStreak = 0;
      const pair = `${fnv1aHex64(actionSig)}:${fnv1aHex64(obsSig)}`;
      pushRing(actionObsRing, pair);
      if (hasTrailingRepeats(actionObsRing, cfg.repeatActionObs)) {
        return setStuck(
          "repeat_action_observation",
          "동일한 도구 실행과 결과가 반복되어 루프를 중단했습니다.",
          String(actionSig || "").slice(0, 120),
        );
      }
      return recordState(pair);
    }

    function recordActionError(actionSig, errorSig) {
      monologueStreak = 0;
      const key = `${fnv1aHex64(actionSig)}:${fnv1aHex64(errorSig)}`;
      const next = (actionErrCounts.get(key) || 0) + 1;
      actionErrCounts.set(key, next);
      if (next >= cfg.repeatActionError) {
        return setStuck(
          "repeat_action_error",
          "동일한 오류가 반복 발생해 루프를 중단했습니다.",
          String(errorSig || "").slice(0, 120),
        );
      }
      return recordState(`err:${key}`);
    }

    function recordMonologue(text = "") {
      monologueStreak += 1;
      const sig = `mono:${fnv1aHex64(String(text || "").trim())}`;
      pushRing(stateRing, sig);
      if (monologueStreak >= cfg.monologue) {
        return setStuck(
          "monologue",
          "진전 없는 응답이 연속 반복되어 루프를 중단했습니다.",
        );
      }
      return clearOk();
    }

    function recordCompaction(beforeBytes, afterBytes) {
      const before = Math.max(0, Number(beforeBytes) || 0);
      const after = Math.max(0, Number(afterBytes) || 0);
      const reducedRatio = before > 0 ? (before - after) / before : 0;
      if (after >= before || reducedRatio < MIN_COMPACTION_REDUCTION_RATIO) {
        compactionNoReduceStreak += 1;
        if (compactionNoReduceStreak >= cfg.compactionNonReduction) {
          return setStuck(
            "compaction_non_reduction",
            "문맥 압축으로 크기가 줄지 않아 루프를 중단했습니다.",
            `${before}B -> ${after}B`,
          );
        }
      } else {
        compactionNoReduceStreak = 0;
      }
      return clearOk();
    }

    function recordToolCall(tc) {
      monologueStreak = 0;
      const hash = hashToolCall(tc);
      const next = (toolCounts.get(hash) || 0) + 1;
      toolCounts.set(hash, next);
      if (next >= cfg.doomLoop) {
        return setStuck(
          "doom_loop",
          "동일한 도구 호출이 반복 감지되어 루프를 중단했습니다.",
          String(tc?.name || ""),
        );
      }
      return clearOk();
    }

    function recordMistake(kind = "mistake") {
      consecutiveMistakes += 1;
      if (consecutiveMistakes >= cfg.consecutiveMistakes) {
        return setStuck(
          "consecutive_mistakes",
          "연속 오류가 허용 상한에 도달해 루프를 중단했습니다.",
          String(kind || ""),
        );
      }
      return clearOk();
    }

    function recordProgress() {
      consecutiveMistakes = 0;
      monologueStreak = 0;
    }

    function resetForUserTurn({ clearCrossTurn = false } = {}) {
      consecutiveMistakes = 0;
      monologueStreak = 0;
      compactionNoReduceStreak = 0;
      actionObsRing.length = 0;
      actionErrCounts.clear();
      stateRing.length = 0;
      lastVerdict = { stuck: false, code: "", reason: "" };
      if (clearCrossTurn) toolCounts.clear();
    }

    return {
      recordState,
      recordActionObservation,
      recordActionError,
      recordMonologue,
      recordCompaction,
      recordToolCall,
      recordMistake,
      recordProgress,
      resetForUserTurn,
      check: () => ({ ...lastVerdict }),
      snapshot: () => ({
        consecutiveMistakes,
        monologueStreak,
        compactionNoReduceStreak,
        trackedTools: toolCounts.size,
      }),
    };
  }

  host.__CONSORSOFFICE_COPILOT_STUCK_DETECTOR__ = Object.freeze({
    DOOM_LOOP_THRESHOLD,
    MAX_CONSECUTIVE_MISTAKES,
    DEFAULT_THRESHOLDS,
    fnv1aHex64,
    canonicalizeToolCall,
    hashToolCall,
    createStuckDetector,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
