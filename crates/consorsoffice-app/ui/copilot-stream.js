// IPC 순서 보장 스트림 버퍼, RFC 8259 스트리밍 접두 JSON 파서, CommonMark 구분자 버퍼, 단일 요청 스트림 세션 관리.
// 스무스 스트리밍 애니메이터(`createSmoothStreamer`) 참조 구현: assistant-ui/assistant-ui (MIT, Copyright (c) 2026 AgentbaseAI Inc., see THIRD_PARTY_NOTICES.md),
// 커밋 f9cdd1ba65fa3fbe18ac9a3039b60265cf5d23f4, `packages/react/src/utils/smooth/useSmooth.ts` 47-124, 240-283 (`TextStreamAnimator`: drainMs 250ms, maxCharIntervalMs 5ms).

(function (host) {
  "use strict";

  const MAX_LIVE_PARSE_CHARS = 64 * 1024;
  const MAX_JSON_DEPTH = 64;
  const CHANNEL_PREFIX = "__CHANNEL__:";

  /**
   * 인덱스 순서가 섞여 도착할 수 있는 IPC 스트림 청크를 기대 인덱스(`nextIndex`) 순으로 정렬해 전달한다.
   */
  function createStreamChannel(
    internals,
    onmessage,
    reportError = (error) => queueMicrotask(() => { throw error; }),
  ) {
    let nextIndex = 0;
    let endIndex = null;
    let cleanedUp = false;
    const holdQueue = new Map();

    const safeEmit = (payload) => {
      try {
        onmessage(payload);
      } catch (err) {
        reportError(err);
      }
    };

    const channel = {
      id: 0,
      cleanup() {
        if (cleanedUp) return;
        cleanedUp = true;
        holdQueue.clear();
        internals.unregisterCallback?.(channel.id);
      },
      toJSON() {
        return CHANNEL_PREFIX + channel.id;
      },
    };

    channel.id = internals.transformCallback((frame) => {
      if (cleanedUp || !frame || typeof frame.index !== "number" || !Number.isInteger(frame.index) || frame.index < nextIndex) {
        return;
      }
      const idx = frame.index;
      if ("end" in frame) {
        endIndex = idx;
        if (nextIndex === endIndex) channel.cleanup();
        return;
      }
      if (idx === nextIndex) {
        safeEmit(frame.message);
        nextIndex += 1;
        while (holdQueue.has(nextIndex)) {
          const queued = holdQueue.get(nextIndex);
          holdQueue.delete(nextIndex);
          safeEmit(queued);
          nextIndex += 1;
        }
        if (endIndex !== null && nextIndex === endIndex) channel.cleanup();
      } else if (!holdQueue.has(idx)) {
        holdQueue.set(idx, frame.message);
      }
    });

    return channel;
  }

  class PartialJSON extends Error {}
  class MalformedJSON extends Error {}

  const isJsonSpace = (ch) => ch === " " || ch === "\n" || ch === "\r" || ch === "\t";
  const isHexDigit = (ch) => {
    const c = ch.charCodeAt(0);
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
  };

  /**
   * RFC 8259 문법 기반 스트리밍 JSON 접두 리더. 닫히지 않은 문자열·배열·객체·불완전 이스케이프·미완성 지수를
   * 읽을 수 있는 안전한 지점까지만 복원하고, 빈 입력이나 구조 오류는 예외로 알린다.
   */
  function parseJSON(input) {
    if (typeof input !== "string") throw new TypeError(`expecting str, got ${typeof input}`);
    const src = input.trim();
    if (!src) throw new Error(`${input} is empty`);

    const len = src.length;
    let pos = 0;

    const failPartial = (msg) => { throw new PartialJSON(`${msg} at ${pos}`); };
    const failMalformed = (msg) => { throw new MalformedJSON(`${msg} at ${pos}`); };
    const skipWs = () => {
      while (pos < len && isJsonSpace(src[pos])) pos += 1;
    };

    function readString() {
      pos += 1; // opening quote
      let out = "";
      let chunkStart = pos;
      while (pos < len) {
        const ch = src[pos];
        if (ch === '"') {
          out += src.slice(chunkStart, pos);
          pos += 1;
          return out;
        }
        if (ch === "\\") {
          out += src.slice(chunkStart, pos);
          const escPos = pos + 1;
          if (escPos >= len) {
            pos = len;
            return out; // 잘린 후행 백슬래시 제거
          }
          const esc = src[escPos];
          if (esc === "u") {
            if (escPos + 4 >= len) {
              // `\uXXXX`가 덜 왔으면 앞부분만 유지한다.
              for (let k = escPos + 1; k < len; k += 1) {
                if (!isHexDigit(src[k])) failMalformed("Invalid unicode escape");
              }
              pos = len;
              return out;
            }
            const hex = src.slice(escPos + 1, escPos + 5);
            if (![...hex].every(isHexDigit)) failMalformed("Invalid unicode escape");
            out += String.fromCharCode(Number.parseInt(hex, 16));
            pos = escPos + 5;
            chunkStart = pos;
            continue;
          }
          const simple =
            esc === '"' ? '"' :
            esc === "\\" ? "\\" :
            esc === "/" ? "/" :
            esc === "b" ? "\b" :
            esc === "f" ? "\f" :
            esc === "n" ? "\n" :
            esc === "r" ? "\r" :
            esc === "t" ? "\t" :
            null;
          if (simple === null) {
            // 미닫힘 문자열 끝 근처의 불완전 이스케이프는 백슬래시 앞에서 자른다.
            if (!src.includes('"', escPos)) {
              pos = len;
              return out;
            }
            failMalformed(`Invalid escape '\\${esc}'`);
          }
          out += simple;
          pos = escPos + 1;
          chunkStart = pos;
          continue;
        }
        if (ch.charCodeAt(0) < 0x20) failMalformed("Unescaped control char");
        pos += 1;
      }
      out += src.slice(chunkStart, len);
      return out;
    }

    function readLiteral(word, value) {
      const end = Math.min(len, pos + word.length);
      const slice = src.slice(pos, end);
      if (slice === word) {
        pos += word.length;
        return value;
      }
      if (end === len && word.startsWith(slice)) {
        pos = len;
        return value;
      }
      failMalformed(`Unexpected token '${slice}'`);
    }

    function readNumber() {
      const start = pos;
      if (src[pos] === "-") pos += 1;
      while (pos < len && !",]} \n\r\t".includes(src[pos])) pos += 1;
      const raw = src.slice(start, pos);
      if (!raw) failMalformed("Expected number");
      if (raw === "-") {
        if (start === 0 || pos >= len) {
          if (start === 0) failMalformed("Standalone '-'");
          failPartial("Incomplete negative sign");
        }
        failMalformed("Standalone '-'");
      }
      try {
        return JSON.parse(raw);
      } catch (err) {
        const expAt = Math.max(raw.lastIndexOf("e"), raw.lastIndexOf("E"));
        if (expAt > 0) {
          try {
            return JSON.parse(raw.slice(0, expAt));
          } catch {
            failMalformed(String(err));
          }
        }
        if (raw.endsWith(".") && raw.length > 1) {
          try {
            return JSON.parse(raw.slice(0, -1));
          } catch {
            failMalformed(String(err));
          }
        }
        failMalformed(String(err));
      }
    }

    function readObject(depth) {
      if (depth > MAX_JSON_DEPTH) failPartial("Nesting limit");
      pos += 1; // '{'
      const obj = {};
      skipWs();
      while (pos < len && src[pos] !== "}") {
        skipWs();
        if (pos >= len) return obj;
        if (src[pos] !== '"') return obj;
        const key = readString();
        skipWs();
        if (pos >= len || src[pos] !== ":") return obj;
        pos += 1;
        skipWs();
        if (pos >= len) return obj;
        try {
          obj[key] = readValue(depth + 1);
        } catch (err) {
          if (err instanceof PartialJSON || err instanceof MalformedJSON) return obj;
          throw err;
        }
        skipWs();
        if (pos < len && src[pos] === ",") {
          pos += 1;
          skipWs();
        } else if (pos < len && src[pos] !== "}") {
          return obj;
        }
      }
      if (pos < len && src[pos] === "}") pos += 1;
      return obj;
    }

    function readArray(depth) {
      if (depth > MAX_JSON_DEPTH) failPartial("Nesting limit");
      pos += 1; // '['
      const arr = [];
      skipWs();
      while (pos < len && src[pos] !== "]") {
        try {
          arr.push(readValue(depth + 1));
        } catch (err) {
          if (err instanceof PartialJSON || err instanceof MalformedJSON) return arr;
          throw err;
        }
        skipWs();
        if (pos < len && src[pos] === ",") {
          pos += 1;
          skipWs();
        } else if (pos < len && src[pos] !== "]") {
          return arr;
        }
      }
      if (pos < len && src[pos] === "]") pos += 1;
      return arr;
    }

    function readValue(depth) {
      skipWs();
      if (pos >= len) failPartial("Unexpected end of input");
      const ch = src[pos];
      if (ch === '"') return readString();
      if (ch === "{") return readObject(depth);
      if (ch === "[") return readArray(depth);
      if (ch === "n") return readLiteral("null", null);
      if (ch === "t") return readLiteral("true", true);
      if (ch === "f") return readLiteral("false", false);
      return readNumber();
    }

    return readValue(0);
  }

  /**
   * CommonMark / GFM 스트리밍 구분자 완결 버퍼: 강조(`**`), 펜스 코드블록(```` ``` ````), 링크(`[t](url)`),
   * 표 파이프(`|...|`), 목록 접두부가 닫힐 때까지 보류하고, 오탐 길이나 개행 시 즉시 플러시한다.
   */
  const LARGE_DOC_LIMIT = 2500;
  const BOLD_SPAN_RE = /\*\*.*?\*\*/;
  const FENCE_OPEN_RE = /```[^\s]+/;
  const LINK_COMPLETE_RE = /^\[.*?\]\(.*?\)$/;
  const BULLET_RE = /^[*-]\s+.+/;
  const TASK_RE = /^[*-]\s+\[[ xX]\]\s+.+/;
  const ORDERED_RE = /^\d+\.\s+.+/;
  const TAG_RE = /<([A-Za-z][A-Za-z0-9\-_]*)>/;
  const ASCII_DIGIT_RE = /^[0-9]$/;
  const MAX_TENTATIVE_BUFFER = 30;

  class MarkdownJoiner {
    constructor() {
      this.buffer = "";
      this.seenChars = 0;
      this.buffering = false;
      this.inFence = false;
      this.inLargeStream = false;
      this.inTable = false;
    }

    #resetBuf() {
      this.buffer = "";
      this.buffering = false;
    }

    #isTentativeLead(ch) {
      return ch === "*" || ch === "<" || ch === "`" || ch === "|" || ch === "[" || ch === "-" || ASCII_DIGIT_RE.test(ch);
    }

    #isClosedInlineToken() {
      if (BOLD_SPAN_RE.test(this.buffer)) return true;
      if (TAG_RE.test(this.buffer)) return true;
      if (LINK_COMPLETE_RE.test(this.buffer)) return true;
      if (BULLET_RE.test(this.buffer) && this.buffer.includes("[")) return TASK_RE.test(this.buffer);
      return BULLET_RE.test(this.buffer) || ORDERED_RE.test(this.buffer) || TASK_RE.test(this.buffer);
    }

    #abandonedTentative(ch) {
      if (this.buffer.startsWith("[") && this.buffer.includes("http")) return false;
      return ch === "\n" || this.buffer.length > MAX_TENTATIVE_BUFFER;
    }

    flush() {
      const tail = this.buffer;
      this.#resetBuf();
      return tail;
    }

    processText(chunk) {
      let emitted = "";
      for (const ch of chunk) {
        if (this.inFence || this.inTable || this.inLargeStream) {
          this.buffer += ch;
          if (ch === "\n") {
            emitted += this.buffer;
            this.#resetBuf();
          } else if (this.inFence && this.buffer.trimEnd() === "```") {
            this.inFence = false;
            emitted += this.buffer;
            this.#resetBuf();
          } else if (this.inTable && this.buffer.length > 10 && !this.buffer.includes("|")) {
            this.inTable = false;
            emitted += this.buffer;
            this.#resetBuf();
          }
          continue;
        }
        if (this.buffering) {
          this.buffer += ch;
          if (FENCE_OPEN_RE.test(this.buffer)) {
            this.inFence = true;
          } else if (this.buffer.startsWith("|") && this.buffer.endsWith("|")) {
            this.inTable = true;
          } else if (this.seenChars > LARGE_DOC_LIMIT) {
            this.inLargeStream = true;
          } else if (this.#isClosedInlineToken() || this.#abandonedTentative(ch)) {
            emitted += this.buffer;
            this.#resetBuf();
          }
          continue;
        }
        if (this.#isTentativeLead(ch)) {
          this.buffer = ch;
          this.buffering = true;
        } else {
          emitted += ch;
        }
      }
      this.seenChars += chunk.length;
      return emitted;
    }
  }

  const FENCE_OPEN = /^```[A-Za-z]*\s*\n?/;

  /**
   * 모델이 쓴 글 전체(덜 왔을 수 있다)에서 사용자에게 보일 답글을 꺼낸다. 모델은 `{"reply": "...", ...}` JSON으로 답하므로 `reply` 글만 보인다.
   * JSON이 아니면(`{`로 시작하지 않으면) 글 전체가 답글이다. 연산(`operations`)은 여기서 읽지 않는다: 전송이 끝난 뒤 엔진이 검증한 결과만 쓴다.
   */
  function extractReply(raw) {
    if (String(raw ?? "").length > MAX_LIVE_PARSE_CHARS) return null;
    const text = String(raw ?? "").replace(/^\s+/, "").replace(FENCE_OPEN, "");
    if (!text.startsWith("{")) return text;
    try {
      const parsed = parseJSON(text);
      return typeof parsed?.reply === "string" ? parsed.reply : "";
    } catch {
      return "";
    }
  }

  /**
   * 단일 요청의 증분 스트림 조립기. `{ requestId, seq, text }`를 순번대로 받아 누적 텍스트를 갱신하고 `onText(shown)`을 호출한다.
   * 다른 요청 조각이나 비문자열 페이로드는 무시하며, 순번이 어긋나면 스트림을 중단하고 최종 응답(`finish`) 시점의 본문 반영에 맡긴다.
   */
  function createStreamSession({ requestId, onText, onTelemetry }) {
    let raw = "";
    let expectedSeq = 0;
    let closed = false;
    let sequenceBroken = false;
    let parseHalted = false;
    let joiner = new MarkdownJoiner();
    let prevReply = "";
    let shown = "";

    const updateVisibleText = () => {
      const reply = extractReply(raw);
      if (reply === null) {
        parseHalted = true;
        return;
      }
      if (!reply.startsWith(prevReply)) {
        // 접두가 달라지면 구분자 버퍼를 초기화해 전체 응답을 다시 출력한다.
        joiner = new MarkdownJoiner();
        shown = joiner.processText(reply);
      } else if (reply.length > prevReply.length) {
        shown += joiner.processText(reply.slice(prevReply.length));
      }
      prevReply = reply;
      onText(shown);
    };

    return {
      /** 순번에 맞는 프레임이면 반영하고 `true`를 반환한다. `kind === "telemetry"`는 64 KiB 파싱 상한 이후에도 수신한다. */
      accept(piece) {
        if (closed || sequenceBroken) return false;
        if (!piece || piece.requestId !== requestId) {
          return false;
        }
        if (piece.kind === "telemetry") {
          if (piece.seq !== expectedSeq) {
            sequenceBroken = true;
            return false;
          }
          expectedSeq += 1;
          onTelemetry?.({
            requestId: piece.requestId,
            seq: piece.seq,
            kind: "telemetry",
            phaseLabel: typeof piece.phaseLabel === "string" ? piece.phaseLabel : "",
            cursorTarget: typeof piece.cursorTarget === "string" ? piece.cursorTarget : "",
            affectedBounds: typeof piece.affectedBounds === "string" ? piece.affectedBounds : "",
          });
          return true;
        }
        if (typeof piece.text !== "string") {
          return false;
        }
        if (piece.seq !== expectedSeq) {
          sequenceBroken = true;
          return false;
        }
        expectedSeq += 1;
        if (parseHalted) return false;
        raw += piece.text;
        updateVisibleText();
        return true;
      },
      /** 세션을 닫고 보류 중인 마크다운 조각을 확정한다. */
      finish() {
        if (closed) return shown;
        closed = true;
        shown += joiner.flush();
        return shown;
      },
      get shown() { return shown; },
      get failed() { return sequenceBroken; },
      get done() { return closed; },
    };
  }

  // 참조 채팅 UI 스트림 애니메이터(파일 머리 주석 및 THIRD_PARTY_NOTICES.md 참조).
  // 기본 5ms/글자(200 cps) 하한 + 250ms 백로그 소진 + `timeToConsume` 잔여 시간 이월 + `minCommitMs` 렌더 쓰로틀 +
  // UTF-16 서로게이트 쌍 경계 보호 + 움직임 줄이기·백그라운드 탭 즉시 커밋.
  const DEFAULT_DRAIN_MS = 250;
  const DEFAULT_MAX_CHAR_INTERVAL_MS = 5;
  const DEFAULT_MAX_CHARS_PER_FRAME = Infinity;
  const DEFAULT_MIN_COMMIT_MS = 0;

  const positiveOr = (value, fallback) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback);
  const nonNegOr = (value, fallback) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback);

  function alignCodePointEnd(str, idx) {
    if (idx <= 0) return 0;
    if (idx >= str.length) return str.length;
    const prev = str.charCodeAt(idx - 1);
    const next = str.charCodeAt(idx);
    // Do not split a UTF-16 surrogate pair.
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      return Math.min(str.length, idx + 1);
    }
    return idx;
  }

  function createSmoothStreamer({
    onText,
    isReducedMotion,
    isDocumentHidden,
    drainMs,
    maxCharIntervalMs,
    maxCharsPerFrame,
    minCommitMs,
    requestAnimationFrame: rafFn,
    cancelAnimationFrame: cafFn,
    now,
  } = {}) {
    const emit = typeof onText === "function" ? onText : () => {};
    const reduced = typeof isReducedMotion === "function" ? isReducedMotion : () => false;
    const hidden = typeof isDocumentHidden === "function" ? isDocumentHidden : () => Boolean(host.document?.hidden);
    const cfgDrainMs = positiveOr(drainMs, DEFAULT_DRAIN_MS);
    const cfgMaxCharIntervalMs = positiveOr(maxCharIntervalMs, DEFAULT_MAX_CHAR_INTERVAL_MS);
    const cfgMaxCharsPerFrame = positiveOr(maxCharsPerFrame, DEFAULT_MAX_CHARS_PER_FRAME);
    const cfgMinCommitMs = nonNegOr(minCommitMs, DEFAULT_MIN_COMMIT_MS);
    const reqFrame = typeof rafFn === "function" ? rafFn : (typeof host.requestAnimationFrame === "function" ? (cb) => host.requestAnimationFrame(cb) : null);
    const cancelFrame = typeof cafFn === "function" ? cafFn : (typeof host.cancelAnimationFrame === "function" ? (id) => host.cancelAnimationFrame(id) : () => {});
    const clock = typeof now === "function" ? now : () => (typeof host.performance?.now === "function" ? host.performance.now() : Date.now());

    let targetText = "";
    let currentText = "";
    let lastUpdateTime = 0;
    let lastCommitTime = -Infinity;
    let animationFrameId = 0;
    let hasStreamed = false;
    let finishing = false;
    let cancelled = false;
    let finishResolvers = [];
    let visBound = false;
    const visDoc = host.document;

    const shouldBypass = () => reduced() || hidden() || !reqFrame || targetText.length > MAX_LIVE_PARSE_CHARS;

    const onVisibilityChange = () => {
      if (!cancelled && hidden()) flushAll();
    };

    function bindVisibility() {
      if (!visBound && visDoc?.addEventListener) {
        visDoc.addEventListener("visibilitychange", onVisibilityChange);
        visBound = true;
      }
    }

    function unbindVisibility() {
      if (visBound && visDoc?.removeEventListener) {
        visDoc.removeEventListener("visibilitychange", onVisibilityChange);
        visBound = false;
      }
    }

    function resolveFinishers() {
      if (finishResolvers.length === 0) return;
      const list = finishResolvers;
      finishResolvers = [];
      for (const resolve of list) resolve();
    }

    function stopLoop() {
      unbindVisibility();
      if (animationFrameId) {
        cancelFrame(animationFrameId);
        animationFrameId = 0;
      }
      lastUpdateTime = 0;
    }

    function flushAll() {
      stopLoop();
      if (currentText !== targetText) {
        currentText = targetText;
        lastCommitTime = clock();
        emit(currentText);
      }
      resolveFinishers();
    }

    function animate() {
      animationFrameId = 0;
      if (cancelled) {
        unbindVisibility();
        resolveFinishers();
        return;
      }
      if (shouldBypass()) {
        flushAll();
        return;
      }
      const currentTime = clock();
      const deltaTime = Math.max(0, currentTime - lastUpdateTime);
      let timeToConsume = deltaTime;

      const remainingChars = targetText.length - currentText.length;
      if (remainingChars <= 0) {
        unbindVisibility();
        if (finishing) resolveFinishers();
        return;
      }

      const baseTimePerChar = Math.min(cfgMaxCharIntervalMs, cfgDrainMs / remainingChars);
      const frameLimit = Math.min(remainingChars, cfgMaxCharsPerFrame);
      const charsToAdd = Math.min(frameLimit, Math.floor(timeToConsume / baseTimePerChar));
      timeToConsume = Math.max(0, timeToConsume - charsToAdd * baseTimePerChar);
      // A cap-limited frame must not bank its surplus time, or the next frame would burst past the cap.
      if (charsToAdd === frameLimit && frameLimit === cfgMaxCharsPerFrame) {
        timeToConsume = 0;
      }

      if (charsToAdd === 0) {
        animationFrameId = reqFrame(animate);
        return;
      }

      const nextLen = alignCodePointEnd(targetText, Math.min(targetText.length, currentText.length + charsToAdd));
      currentText = targetText.slice(0, nextLen);
      lastUpdateTime = currentTime - timeToConsume;

      const isComplete = currentText.length >= targetText.length;
      if (!isComplete) {
        animationFrameId = reqFrame(animate);
      } else {
        unbindVisibility();
      }
      if (isComplete || currentTime - lastCommitTime >= cfgMinCommitMs) {
        lastCommitTime = currentTime;
        emit(currentText);
      }
      if (isComplete && finishing) {
        resolveFinishers();
      }
    }

    function startLoop() {
      if (cancelled || animationFrameId || currentText.length >= targetText.length) return;
      if (shouldBypass()) {
        flushAll();
        return;
      }
      bindVisibility();
      lastUpdateTime = clock();
      animationFrameId = reqFrame(animate);
    }

    return {
      push(nextText) {
        if (cancelled) return;
        const text = String(nextText ?? "");
        if (text.length > 0) hasStreamed = true;
        if (!text.startsWith(currentText)) {
          stopLoop();
          currentText = "";
          lastCommitTime = -Infinity;
          targetText = text;
          if (!text) {
            hasStreamed = false;
            emit("");
            return;
          }
        } else {
          targetText = text;
          if (!text) {
            hasStreamed = false;
            return;
          }
        }
        if (shouldBypass()) {
          flushAll();
          return;
        }
        if (currentText.length === 0 && targetText.length > 0) {
          currentText = targetText.slice(0, alignCodePointEnd(targetText, 1));
          lastCommitTime = clock();
          emit(currentText);
        }
        startLoop();
      },
      finish(finalText) {
        if (cancelled) return Promise.resolve();
        finishing = true;
        if (finalText !== undefined) {
          const text = String(finalText ?? "");
          if (!text.startsWith(currentText)) {
            stopLoop();
            const hadShown = currentText.length > 0;
            currentText = "";
            lastCommitTime = -Infinity;
            targetText = text;
            if (!text) {
              if (hadShown) emit("");
              resolveFinishers();
              return Promise.resolve();
            }
          } else {
            targetText = text;
          }
        }
        // Upstream useSmooth.ts settle rule: if nothing streamed before settle, commit immediately.
        if (!hasStreamed && currentText.length === 0) {
          flushAll();
          return Promise.resolve();
        }
        if (shouldBypass() || currentText.length >= targetText.length) {
          flushAll();
          return Promise.resolve();
        }
        return new Promise((resolve) => {
          finishResolvers.push(resolve);
          if (currentText.length === 0 && targetText.length > 0) {
            currentText = targetText.slice(0, alignCodePointEnd(targetText, 1));
            lastCommitTime = clock();
            emit(currentText);
          }
          startLoop();
        });
      },
      cancel() {
        cancelled = true;
        stopLoop();
        resolveFinishers();
      },
      get shown() { return currentText; },
      get active() { return !cancelled && Boolean(animationFrameId); },
    };
  }

  host.__CONSORSOFFICE_COPILOT_STREAM__ = Object.freeze({
    MAX_LIVE_PARSE_CHARS, CHANNEL_PREFIX, DEFAULT_DRAIN_MS, DEFAULT_MAX_CHAR_INTERVAL_MS,
    createStreamChannel, parseJSON, PartialJSON, MalformedJSON, MarkdownJoiner, extractReply, createStreamSession, createSmoothStreamer,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
