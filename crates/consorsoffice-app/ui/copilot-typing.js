// UTF-16 코드 포인트 단위 타자기 상태 기계: 속도 지터·문장 끝 쉼·일시정지·재개·즉시 완료 지원(PD-268).

(function (host) {
  "use strict";

  const DEFAULT_TYPE_SPEED = 24;
  const MAX_TOTAL_MS = 6000;
  const SENTENCE_PAUSE_MS = 180;
  const SENTENCE_BOUNDARY_RE = /[.!?。！？…]$|\n$/;

  const STATE_IDLE = 0;
  const STATE_ACTIVE = 1;
  const STATE_PAUSED = 2;

  /** UTF-16 서로게이트 쌍이 쪼개지지 않도록 코드 포인트별 끝 오프셋 배열을 구한다. */
  function stopsOf(text) {
    const offsets = [];
    for (let i = 0; i < text.length; ) {
      const cp = text.codePointAt(i);
      i += cp > 0xffff ? 2 : 1;
      offsets.push(i);
    }
    return offsets;
  }

  /** 첫 번째 유니코드 코드 포인트와 나머지를 서로게이트 쌍을 쪼개지 않고 분리한다(3단계 편집 ②→③용). */
  function splitFirstCodePoint(text) {
    const source = String(text ?? "");
    if (!source) return { first: "", firstLen: 0, rest: "" };
    const cp = source.codePointAt(0);
    const firstLen = cp > 0xffff ? 2 : 1;
    return {
      first: source.slice(0, firstLen),
      firstLen,
      rest: source.slice(firstLen),
    };
  }

  /**
   * 3단계 편집 연출 계획:
   * ① 교체할 기존 텍스트 선택 하이라이트(구조 변경이거나 교체할 기존 텍스트가 없으면 생략)
   * ② 첫 글자(코드 포인트)로 선택 구간을 한 번에 교체
   * ③ 나머지 텍스트를 글자 단위로 순차 삽입
   */
  function planThreeStageEdit(text, { hasExisting = false, structural = false } = {}) {
    const { first, firstLen, rest } = splitFirstCodePoint(text);
    return {
      skipSelection: Boolean(structural) || !hasExisting,
      firstChar: first,
      firstLength: firstLen,
      restText: rest,
    };
  }

  function createTypist({
    setTimeout = host.setTimeout.bind(host),
    clearTimeout = host.clearTimeout.bind(host),
    random = Math.random,
    typeSpeed = DEFAULT_TYPE_SPEED,
    maxTotalMs = MAX_TOTAL_MS,
    sentencePauseMs = SENTENCE_PAUSE_MS,
    onBlink = () => {},
  } = {}) {
    let phase = STATE_IDLE;
    let timerId = null;
    let activeJob = null;

    const jitterDelay = (baseMs) => baseMs + Math.round((random() * baseMs) * 0.5);

    function clearPendingTimer() {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    }

    function settleJob(job, completed) {
      if (activeJob === job) {
        activeJob = null;
        phase = STATE_IDLE;
        clearPendingTimer();
        onBlink(true);
      }
      const typedLen = job.at > 0 ? (job.stops[job.at - 1] ?? 0) : 0;
      job.resolve({ typed: typedLen, completed });
    }

    function enqueueTick(job, delayMs) {
      if (activeJob !== job) return;
      if (phase === STATE_PAUSED) {
        job.pendingDelayMs = delayMs;
        return;
      }
      clearPendingTimer();
      timerId = setTimeout(() => {
        timerId = null;
        if (activeJob !== job || phase !== STATE_ACTIVE) return;
        if (job.at >= job.stops.length) {
          settleJob(job, true);
          return;
        }
        onBlink(false);
        job.at = Math.min(job.stops.length, job.at + job.step);
        const prefix = job.text.slice(0, job.stops[job.at - 1]);
        job.onText(prefix);
        if (activeJob !== job) return;
        if (job.at >= job.stops.length) {
          enqueueTick(job, jitterDelay(typeSpeed));
          return;
        }
        const atSentenceEnd = SENTENCE_BOUNDARY_RE.test(prefix);
        if (atSentenceEnd && sentencePauseMs > 0) {
          onBlink(true);
          enqueueTick(job, sentencePauseMs);
        } else {
          enqueueTick(job, jitterDelay(typeSpeed));
        }
      }, delayMs);
    }

    /**
     * `text`를 코드 포인트 경계 단위로 점진 입력한다. 완료 시 `{ typed, completed }`로 귀결된다.
     */
    function type(text, onText) {
      const source = String(text ?? "");
      if (activeJob) settleJob(activeJob, false);
      const stops = stopsOf(source);
      const minFrames = Math.max(1, Math.floor(maxTotalMs / Math.max(1, typeSpeed * 1.25)));
      const step = Math.max(1, Math.ceil(stops.length / minFrames));
      return new Promise((resolve) => {
        const job = { text: source, stops, at: 0, step, onText, resolve, pendingDelayMs: null };
        activeJob = job;
        phase = STATE_ACTIVE;
        if (stops.length === 0) {
          settleJob(job, true);
          return;
        }
        enqueueTick(job, jitterDelay(typeSpeed));
      });
    }

    function pause() {
      if (!activeJob || phase !== STATE_ACTIVE) return;
      phase = STATE_PAUSED;
      clearPendingTimer();
      activeJob.pendingDelayMs ??= jitterDelay(typeSpeed);
      onBlink(true);
    }

    function resume() {
      if (!activeJob || phase !== STATE_PAUSED) return;
      phase = STATE_ACTIVE;
      const delayMs = activeJob.pendingDelayMs ?? jitterDelay(typeSpeed);
      activeJob.pendingDelayMs = null;
      enqueueTick(activeJob, delayMs);
    }

    function stop() {
      if (activeJob) settleJob(activeJob, false);
    }

    function finish() {
      const job = activeJob;
      if (!job) return;
      job.at = job.stops.length;
      job.onText(job.text);
      settleJob(job, true);
    }

    return {
      type,
      stop,
      finish,
      pause,
      resume,
      get running() { return activeJob !== null; },
      get paused() { return phase === STATE_PAUSED; },
    };
  }

  host.__CONSORSOFFICE_COPILOT_TYPING__ = Object.freeze({
    DEFAULT_TYPE_SPEED, MAX_TOTAL_MS, SENTENCE_PAUSE_MS, createTypist, stopsOf, splitFirstCodePoint, planThreeStageEdit,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
