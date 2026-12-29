// 참조 구현:
// - microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation), 커밋 67a968330f376e5b3791e2778caf27cd908c5781,
//   src/freehand/runtime/compaction.py:14-15, 175-207, 251-261 및 src/freehand/runtime/agent.py:540-547
// - badlogic/pi-mono (MIT License, Copyright (c) 2026 Earendil Inc.),
//   packages/coding-agent/src/core/compaction/compaction.ts, packages/ai/src/utils/overflow.ts
//
// FIPS 180-4 SHA-256 콘텐츠 영수증, O(N) 누적 바이트 기반 청크 정렬 이력 퇴출, UTF-8 안전 중간 절삭,
// 문맥 오버플로우 판별·체크포인트 요약 및 도구 루프 중복 제거 유틸리티.

(function (host) {
  "use strict";

  const DEFAULT_MAX_HISTORY = 16;
  const DEFAULT_CHUNK_SIZE = 8;
  const DEFAULT_MAX_HISTORY_BYTES = 48 * 1024;
  const DEFAULT_MAX_LOOP_BYTES = 24 * 1024;
  const MAX_HISTORY_ITEM_BYTES = 16 * 1024;
  const COMPACT_RECEIPT_THRESHOLD = 1024;
  const PRUNE_PROTECT_BYTES = 16 * 1024;
  const PRUNE_MINIMUM_BYTES = 4 * 1024;
  const PRUNE_MASK_PREFIX = "[이전 도구 출력 생략";
  const PINNED_GOAL_PREFIX = "[초기 작업 목표·제약 고정] ";
  const MAX_PINNED_GOAL_BYTES = 512;

  // FIPS 180-4 §4.2.2 소수 세제곱근 상수
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  const SHA256_INIT = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const HEX_BYTE_LUT = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, "0"));
  const textEncoder = typeof host.TextEncoder === "function" ? new host.TextEncoder() : null;
  const workSchedule = new Uint32Array(64);
  const blockWords = new Uint32Array(16);

  function encodeUtf8(text) {
    const src = String(text ?? "");
    if (textEncoder) return textEncoder.encode(src);
    const bytes = [];
    for (let i = 0; i < src.length; i += 1) {
      let cp = src.charCodeAt(i);
      if (cp < 0x80) {
        bytes.push(cp);
        continue;
      }
      if (cp < 0x800) {
        bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
        continue;
      }
      if (cp >= 0xd800 && cp <= 0xdbff) {
        const low = i + 1 < src.length ? src.charCodeAt(i + 1) : 0;
        if (low >= 0xdc00 && low <= 0xdfff) {
          cp = 0x10000 + (((cp - 0xd800) << 10) | (low - 0xdc00));
          i += 1;
          bytes.push(
            0xf0 | (cp >> 18),
            0x80 | ((cp >> 12) & 0x3f),
            0x80 | ((cp >> 6) & 0x3f),
            0x80 | (cp & 0x3f),
          );
          continue;
        }
        bytes.push(0xef, 0xbf, 0xbd);
        continue;
      }
      if (cp >= 0xdc00 && cp <= 0xdfff) {
        bytes.push(0xef, 0xbf, 0xbd);
        continue;
      }
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
    return new Uint8Array(bytes);
  }

  function utf8Len(text) {
    return encodeUtf8(text).length;
  }

  function clipUtf8(text, maxBytes) {
    const str = String(text ?? "");
    const limit = Number(maxBytes);
    if (!(limit > 0)) return "";
    const clipper = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes;
    if (typeof clipper === "function") return clipper(str, limit);
    if (str.length * 3 <= limit) return str;
    let used = 0;
    let cursor = 0;
    while (cursor < str.length) {
      const lead = str.charCodeAt(cursor);
      let span = 1;
      let cost;
      if (lead < 0x80) {
        cost = 1;
      } else if (lead < 0x800) {
        cost = 2;
      } else if (lead >= 0xd800 && lead <= 0xdbff && cursor + 1 < str.length) {
        const trail = str.charCodeAt(cursor + 1);
        if (trail >= 0xdc00 && trail <= 0xdfff) {
          span = 2;
          cost = 4;
        } else {
          cost = 3;
        }
      } else {
        cost = 3;
      }
      if (used + cost > limit) break;
      used += cost;
      cursor += span;
    }
    return cursor >= str.length ? str : str.slice(0, cursor);
  }

  /** 순수 JS FIPS 180-4 SHA-256 다이제스트(64자 소문자 16진수). */
  function sha256Hex(text) {
    const msg = encodeUtf8(text);
    const bitLenHi = Math.floor((msg.length * 8) / 0x100000000);
    const bitLenLo = (msg.length * 8) >>> 0;
    const paddedLen = Math.ceil((msg.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(msg);
    padded[msg.length] = 0x80;

    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, bitLenHi, false);
    view.setUint32(paddedLen - 4, bitLenLo, false);

    let h0 = SHA256_INIT[0];
    let h1 = SHA256_INIT[1];
    let h2 = SHA256_INIT[2];
    let h3 = SHA256_INIT[3];
    let h4 = SHA256_INIT[4];
    let h5 = SHA256_INIT[5];
    let h6 = SHA256_INIT[6];
    let h7 = SHA256_INIT[7];

    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let t = 0; t < 16; t += 1) {
        workSchedule[t] = view.getUint32(offset + t * 4, false);
      }
      for (let t = 16; t < 64; t += 1) {
        const w15 = workSchedule[t - 15];
        const w2 = workSchedule[t - 2];
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        workSchedule[t] = (workSchedule[t - 16] + s0 + workSchedule[t - 7] + s1) | 0;
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let t = 0; t < 64; t += 1) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[t] + workSchedule[t]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) | 0;
        h = g;
        g = f;
        f = e;
        e = (d + temp1) | 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) | 0;
      }

      h0 = (h0 + a) | 0;
      h1 = (h1 + b) | 0;
      h2 = (h2 + c) | 0;
      h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0;
      h5 = (h5 + f) | 0;
      h6 = (h6 + g) | 0;
      h7 = (h7 + h) | 0;
    }

    blockWords[0] = h0 >>> 0;
    blockWords[1] = h1 >>> 0;
    blockWords[2] = h2 >>> 0;
    blockWords[3] = h3 >>> 0;
    blockWords[4] = h4 >>> 0;
    blockWords[5] = h5 >>> 0;
    blockWords[6] = h6 >>> 0;
    blockWords[7] = h7 >>> 0;

    let hex = "";
    for (let i = 0; i < 8; i += 1) {
      const w = blockWords[i];
      hex += HEX_BYTE_LUT[(w >>> 24) & 0xff];
      hex += HEX_BYTE_LUT[(w >>> 16) & 0xff];
      hex += HEX_BYTE_LUT[(w >>> 8) & 0xff];
      hex += HEX_BYTE_LUT[w & 0xff];
    }
    return hex;
  }

  function extractPinnedTaskConstraints(rawHistory) {
    if (!Array.isArray(rawHistory) || rawHistory.length === 0) return "";
    for (const entry of rawHistory) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.role !== "user") continue;
      const text = String(entry.text ?? entry.content ?? "").trim();
      if (!text || text.startsWith(SUMMARY_PREFIX) || text.startsWith(PINNED_GOAL_PREFIX)) continue;
      return clipUtf8(text.replace(/\s+/g, " "), MAX_PINNED_GOAL_BYTES);
    }
    return "";
  }

  /**
   * 단일 패스 + 누적 바이트 테이블 기반 청크 정렬 이력 퇴출기.
   * 항상 앞에서부터 `chunkSize`의 배수 단위로만 잘라내어 프롬프트 캐시 접두 일관성을 보존한다.
   * `options.pinInitialGoal`이 참이면 앞단 퇴출이 발생할 때 최초 사용자 목표·제약을 고정 메시지로 보존한다.
   */
  function compactHistory(
    rawHistory,
    maxItems = DEFAULT_MAX_HISTORY,
    chunkSize = DEFAULT_CHUNK_SIZE,
    maxBytes = DEFAULT_MAX_HISTORY_BYTES,
    options = null,
  ) {
    if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];
    const rawStep = Math.max(2, Number(chunkSize) || DEFAULT_CHUNK_SIZE);
    const step = rawStep - (rawStep % 2);
    const limitItems = Math.max(1, Number(maxItems) || DEFAULT_MAX_HISTORY);
    const limitBytes = Math.max(256, Number(maxBytes) || DEFAULT_MAX_HISTORY_BYTES);

    const sanitized = [];
    const prefixBytes = [0];
    for (const entry of rawHistory) {
      if (!entry || typeof entry !== "object") continue;
      const role = entry.role === "assistant" ? "assistant" : "user";
      const text = clipUtf8(String(entry.text ?? entry.content ?? "").trim(), MAX_HISTORY_ITEM_BYTES);
      if (!text) continue;
      sanitized.push({ role, text });
      prefixBytes.push(prefixBytes[prefixBytes.length - 1] + utf8Len(text) + 16);
    }

    const totalLen = sanitized.length;
    if (totalLen === 0) return [];
    const totalBytes = prefixBytes[totalLen];
    const minKeep = Math.min(2, totalLen);
    const maxDrop = totalLen - minKeep;

    let dropStart = 0;
    if (totalLen > limitItems && maxDrop > 0) {
      const surplus = totalLen - limitItems;
      const alignedDrop = Math.ceil(surplus / step) * step;
      dropStart = Math.min(maxDrop, alignedDrop);
    }
    while (dropStart + step <= maxDrop && totalBytes - prefixBytes[dropStart] > limitBytes) {
      dropStart += step;
    }
    if (totalBytes - prefixBytes[dropStart] > limitBytes) {
      dropStart = maxDrop;
    }
    const kept = sanitized.slice(dropStart);
    if (options?.pinInitialGoal && dropStart > 0 && kept.length > 0) {
      const alreadyPinned = kept.some((m) => m.text.startsWith(PINNED_GOAL_PREFIX));
      const goal = alreadyPinned ? "" : extractPinnedTaskConstraints(sanitized);
      if (goal) {
        const prefix = `${PINNED_GOAL_PREFIX}${goal}`;
        if (kept[0].role === "user") {
          kept[0] = { role: "user", text: clipUtf8(`${prefix}\n\n${kept[0].text}`, MAX_HISTORY_ITEM_BYTES) };
        } else {
          return [{ role: "user", text: prefix }, ...kept.slice(0, Math.max(1, kept.length - 1))];
        }
      }
    }
    return kept;
  }

  function cmpCodeUnits(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function intOr(raw, fallback, minVal = 0) {
    const num = Number(raw);
    return Number.isFinite(num) ? Math.max(minVal, Math.floor(num)) : fallback;
  }

  function canonicalExtraFields(tc, consumedKeys) {
    if (!tc || typeof tc !== "object") return "";
    const extraKeys = Object.keys(tc)
      .filter((k) => k !== "name" && !consumedKeys.has(k) && tc[k] !== undefined)
      .sort(cmpCodeUnits);
    if (extraKeys.length === 0) return "";
    const extraObj = {};
    for (const k of extraKeys) {
      const v = tc[k];
      extraObj[k] = typeof v === "string" ? v.trim() : v;
    }
    return JSON.stringify(extraObj);
  }

  const TOOL_KEY_BUILDERS = {
    read_sheet_range(tc) {
      const sheet = String(tc?.sheet || "").trim();
      const range = String(tc?.range || "").trim().toUpperCase();
      return { base: `${sheet}|${range}`, consumed: new Set(["sheet", "range"]) };
    },
    find_sheet_cells(tc) {
      const sheet = String(tc?.sheet || "").trim();
      const query = String(tc?.query || "").trim().replace(/\s+/g, " ");
      return { base: `${sheet}|${query}`, consumed: new Set(["sheet", "query"]) };
    },
    read_doc_blocks(tc) {
      const s = intOr(tc?.startIndex, 0, 0);
      const e = intOr(tc?.endIndex, s, s);
      return { base: `${s}:${e}`, consumed: new Set(["startIndex", "endIndex"]) };
    },
    search_pdf_pages(tc) {
      return { base: String(tc?.query || "").trim().replace(/\s+/g, " "), consumed: new Set(["query"]) };
    },
    read_slides(tc) {
      const rawStart = tc?.start !== undefined ? tc.start : tc?.startIndex;
      const s = intOr(rawStart, 0, 0);
      const c = intOr(tc?.count, 5, 1);
      return { base: `${s}:${c}`, consumed: new Set(["start", "startIndex", "count"]) };
    },
    read_base_records(tc) {
      const tbl = String(tc?.table || "").trim();
      const q = String(tc?.query || "").trim().replace(/\s+/g, " ");
      const off = intOr(tc?.offset, 0, 0);
      const lim = intOr(tc?.limit, 50, 1);
      return { base: `${tbl}|${q}|${off}:${lim}`, consumed: new Set(["table", "query", "offset", "limit"]) };
    },
  };

  function normalizeToolKey(name, tc) {
    const key = String(name || "").trim();
    const builder = TOOL_KEY_BUILDERS[key];
    if (!builder) {
      return `${key}:${canonicalExtraFields(tc, new Set())}`;
    }
    const { base, consumed } = builder(tc);
    const extra = canonicalExtraFields(tc, consumed);
    return extra ? `${key}:${base}|${extra}` : `${key}:${base}`;
  }

  function summarizeOpTarget(op) {
    if (!op || typeof op !== "object") return "invalid";
    const kind = String(op.kind || op.op || op.type || "unknown");
    const parts = [];
    if (op.sheet) parts.push(clipUtf8(String(op.sheet), 32));
    if (op.range) parts.push(clipUtf8(String(op.range), 32));
    else if (op.coord) parts.push(clipUtf8(String(op.coord), 16));
    else if (op.dataRange) parts.push(clipUtf8(String(op.dataRange), 32));
    else if (op.sourceRange) parts.push(`${clipUtf8(String(op.sourceRange), 24)}->${clipUtf8(String(op.destCell || ""), 12)}`);
    else if (Number.isInteger(op.slideIndex)) parts.push(`slide#${op.slideIndex}`);
    else if (Number.isInteger(op.index)) parts.push(`#${op.index}`);
    else if (Number.isInteger(op.startIndex)) parts.push(`#${op.startIndex}..#${op.endIndex ?? op.startIndex}`);
    else if (op.id) parts.push(clipUtf8(String(op.id), 24));
    if (Array.isArray(op.cells)) parts.push(`${op.cells.length}cells`);
    else if (Array.isArray(op.replacements)) parts.push(`${op.replacements.length}reps`);
    if (typeof op.search === "string" && op.search) {
      parts.push(`"${clipUtf8(op.search, 64)}"`);
    }
    return parts.length > 0 ? `${kind}(${parts.join(":")})` : kind;
  }

  function formatCompactReceipt(prefix, hashHex, byteSize) {
    return `${prefix} sha256=${hashHex.slice(0, 12)} (${byteSize}B 생략)`;
  }

  /**
   * 턴 내 에이전트 루프 상태(읽기 도구 중복 캐시·검증 오류 요약·단계 바이트 상한 관리)를 생성한다.
   */
  function createLoopCompactor({ maxLoopBytes = DEFAULT_MAX_LOOP_BYTES } = {}) {
    const budgetBytes = Math.max(512, Number(maxLoopBytes) || DEFAULT_MAX_LOOP_BYTES);
    const readCache = new Map();

    async function runCachedReadTool(mod, tc, executorFn) {
      const name = String(tc?.name || "");
      const canonical = normalizeToolKey(name, tc);
      const cacheKey = `${String(mod || "")}|${canonical}`;
      const hit = readCache.get(cacheKey);
      if (hit) {
        return {
          cached: true,
          name,
          receipt: `[도구 캐시 영수증] ${name}(${hit.argsSummary}) sha256=${hit.sha256.slice(0, 12)} (앞선 단계 ${hit.bytes}B 동일 결과 재사용)`,
        };
      }
      const result = await executorFn(mod, name, tc);
      const payloadJson = JSON.stringify(result);
      const sha = sha256Hex(payloadJson);
      const argsSummary = clipUtf8(canonical.slice(name.length + 1), 64);
      readCache.set(cacheKey, { sha256: sha, bytes: utf8Len(payloadJson), argsSummary });
      return { cached: false, name, result, sha256: sha };
    }

    function summarizeValidationFailure(res, normalizedOps, issues) {
      const opsList = Array.isArray(normalizedOps) ? normalizedOps : [];
      const targets = opsList.map(summarizeOpTarget);
      const shownTargets = targets.slice(0, 4).join(", ");
      const overflowTargets = targets.length > 4 ? ` 외 ${targets.length - 4}건` : "";
      const summary = Array.isArray(issues) ? issues.slice(0, 6).join("; ") : String(issues || "");
      const replyLead = clipUtf8(String(res?.reply || "").trim(), 120);
      const opSummary = `연산 검증 실패(${targets.length}건: ${clipUtf8(shownTargets + overflowTargets, 80)})`;
      return {
        assistantText: replyLead ? `${replyLead} [${opSummary}]` : opSummary,
        userText: `[자동 검증 게이트 오류] 대상 [${shownTargets}${overflowTargets}]: ${summary}. 원문 JSON은 생략되었으며, 오류를 수정해 유효한 operations만 다시 작성하십시오.`,
      };
    }

    function summarizeDroppedOperations(res) {
      const dropped = Number(res?.droppedOperations) || 0;
      const reasons = Array.isArray(res?.droppedReasons) ? res.droppedReasons.slice(0, 8) : [];
      const detail = reasons.length > 0 ? reasons.join("; ") : "엔진 입력 규칙(좌표·범위·유일 검색·상한) 불일치";
      const replyLead = clipUtf8(String(res?.reply || "").trim(), 120);
      return {
        assistantText: replyLead || `일부 연산 거부됨 (${dropped}건)`,
        userText: `[엔진 연산 검증 거부(${dropped}건)] ${detail}. 거절 사유를 반영해 유효한 operations만 다시 작성하십시오.`,
      };
    }

    function pushStepPair(loopSteps, assistantText, userText, extra = null) {
      if (!Array.isArray(loopSteps)) return;
      const aStep = { role: "assistant", text: clipUtf8(String(assistantText ?? ""), MAX_HISTORY_ITEM_BYTES) };
      const uStep = { role: "user", text: clipUtf8(String(userText ?? ""), MAX_HISTORY_ITEM_BYTES) };
      if (extra && typeof extra === "object") {
        if (typeof extra.assistantText === "string") aStep.assistantText = clipUtf8(extra.assistantText, MAX_HISTORY_ITEM_BYTES);
        if (Array.isArray(extra.toolCalls)) aStep.toolCalls = extra.toolCalls;
        if (Array.isArray(extra.toolResults)) uStep.toolResults = extra.toolResults;
        if (typeof extra.toolOutput === "string") uStep.toolOutput = clipUtf8(extra.toolOutput, MAX_HISTORY_ITEM_BYTES);
      }
      loopSteps.push(aStep, uStep);

      let totalBytes = 0;
      for (const step of loopSteps) {
        totalBytes += utf8Len(step.text);
        if (Array.isArray(step.toolResults)) {
          for (const tr of step.toolResults) totalBytes += utf8Len(tr?.output);
        }
      }

      for (let i = 0; i + 2 < loopSteps.length && totalBytes > budgetBytes; i += 1) {
        const current = loopSteps[i].text;
        const currentBytes = utf8Len(current);
        if (currentBytes > COMPACT_RECEIPT_THRESHOLD) {
          const receipt = formatCompactReceipt("[단계 영수증]", sha256Hex(current), currentBytes);
          const saved = currentBytes - utf8Len(receipt);
          if (saved > 0) {
            loopSteps[i].text = receipt;
            if (loopSteps[i].toolOutput) loopSteps[i].toolOutput = receipt;
            totalBytes -= saved;
          }
        }
        if (totalBytes > budgetBytes && Array.isArray(loopSteps[i].toolResults)) {
          let mutated = false;
          const nextResults = loopSteps[i].toolResults.map((tr) => {
            if (!tr || typeof tr.output !== "string") return tr;
            const outBytes = utf8Len(tr.output);
            if (outBytes <= COMPACT_RECEIPT_THRESHOLD) return tr;
            const receipt = formatCompactReceipt("[단계 영수증]", sha256Hex(tr.output), outBytes);
            const saved = outBytes - utf8Len(receipt);
            if (saved <= 0) return tr;
            totalBytes -= saved;
            mutated = true;
            return { ...tr, output: receipt };
          });
          if (mutated) loopSteps[i].toolResults = nextResults;
        }
      }
    }

    return {
      runCachedReadTool,
      summarizeValidationFailure,
      summarizeDroppedOperations,
      pushStepPair,
    };
  }

  /**
   * 직전 답변 평가 한 줄이 있는 경우 질문 바이트 상한 내에서 질문을 자른 뒤 꼬리에 덧붙인다.
   */
  function withFeedbackNote(prompt, note, maxBytes) {
    const cleanPrompt = String(prompt ?? "");
    const cleanNote = String(note ?? "").trim();
    if (!cleanNote) return cleanPrompt;
    const suffix = "\n" + cleanNote;
    const room = Math.max(0, Number(maxBytes) - utf8Len(suffix));
    return clipUtf8(cleanPrompt, room) + suffix;
  }

  const SUMMARY_PREFIX = "이전 대화 이력이 다음 체크포인트로 압축되었습니다:\n\n<summary>\n";
  const SUMMARY_SUFFIX = "\n</summary>";
  const RATE_LIMIT_RE = /rate limit|too many requests|throttl/i;
  const OVERFLOW_RE = /context[_ ](?:length|window).*(?:exceed|limit)|exceeds.*context (?:window|length)|maximum context|prompt (?:is )?too long|input (?:is )?too long|input token count.*exceeds|maximum prompt length|exceeded model token limit|context window exceeds|reduce the length of the messages|exceeds the available context size|exceeded the model's context size|context_length_exceeded|request too large|http 413/i;

  function clipUtf8Tail(text, maxBytes) {
    const str = String(text ?? "");
    const limit = Number(maxBytes);
    if (!(limit > 0) || !str) return "";
    if (utf8Len(str) <= limit) return str;
    let used = 0;
    let cursor = str.length;
    while (cursor > 0) {
      let step = 1;
      let cost = 1;
      const code = str.charCodeAt(cursor - 1);
      if (code >= 0xdc00 && code <= 0xdfff && cursor >= 2) {
        const lead = str.charCodeAt(cursor - 2);
        if (lead >= 0xd800 && lead <= 0xdbff) {
          step = 2;
          cost = 4;
        } else {
          cost = 3;
        }
      } else if (code < 0x80) {
        cost = 1;
      } else if (code < 0x800) {
        cost = 2;
      } else {
        cost = 3;
      }
      if (used + cost > limit) break;
      used += cost;
      cursor -= step;
    }
    return str.slice(cursor);
  }

  /**
   * UTF-8 문자 경계와 서로게이트 쌍을 보존하며 앞·뒤 절반을 남기고 중간을 생략 표지로 치환한다.
   */
  function truncateMiddleUtf8(text, maxBytes) {
    const str = String(text ?? "");
    const limit = Math.floor(Number(maxBytes) || 0);
    if (limit <= 0) return "";
    const totalBytes = utf8Len(str);
    if (totalBytes <= limit) return str;
    const markerReserve = 48;
    if (limit <= markerReserve + 8) {
      return clipUtf8(str, limit);
    }
    const contentBudget = limit - markerReserve;
    const headBudget = Math.floor(contentBudget / 2);
    const tailBudget = contentBudget - headBudget;
    const head = clipUtf8(str, headBudget);
    const tail = clipUtf8Tail(str, tailBudget);
    const removed = Math.max(0, totalBytes - utf8Len(head) - utf8Len(tail));
    const marker = `\n…[${removed}B 생략]…\n`;
    const combined = head + marker + tail;
    return utf8Len(combined) <= limit ? combined : clipUtf8(combined, limit);
  }

  function isContextOverflowError(errOrText) {
    const msg = typeof errOrText === "string"
      ? errOrText
      : String(errOrText?.message || errOrText || "");
    if (!msg || RATE_LIMIT_RE.test(msg)) return false;
    return OVERFLOW_RE.test(msg);
  }

  function wrapCompactionSummary(summary) {
    const body = clipUtf8(String(summary ?? "").trim(), MAX_HISTORY_ITEM_BYTES - 128);
    return `${SUMMARY_PREFIX}${body}${SUMMARY_SUFFIX}`;
  }

  function extractPreviousSummary(history) {
    if (!Array.isArray(history) || history.length === 0) return "";
    const first = String(history[0]?.text ?? "");
    if (first.startsWith(SUMMARY_PREFIX) && first.endsWith(SUMMARY_SUFFIX)) {
      return first.slice(SUMMARY_PREFIX.length, first.length - SUMMARY_SUFFIX.length).trim();
    }
    return "";
  }

  function buildDeterministicFallbackSummary(history, previousSummary) {
    const items = Array.isArray(history) ? history : [];
    const userGoals = [];
    const doneNotes = [];
    for (const entry of items) {
      const text = String(entry?.text ?? "").trim();
      if (!text) continue;
      if (text.startsWith(SUMMARY_PREFIX)) continue;
      const line = clipUtf8(text.replace(/\s+/g, " "), 220);
      if (entry.role === "assistant") {
        if (doneNotes.length < 6) doneNotes.push(`- ${line}`);
      } else if (userGoals.length < 4) {
        userGoals.push(`- ${line}`);
      }
    }
    const sections = [
      "## Goal",
      userGoals.length > 0 ? userGoals.join("\n") : "- 이전 사용자 요청 이어서 수행",
      "## Constraints & Preferences",
      "- 기존 문서 구조·좌표·서식 제약을 유지한다.",
      "## Progress",
      "### Done",
      doneNotes.length > 0 ? doneNotes.join("\n") : "- 이전 대화 단계 완료",
      "### In Progress",
      "- 현재 턴 요청 처리 중",
      "### Blocked",
      "- 문맥 길이 초과로 이전 대화가 자동 압축됨",
      "## Key Decisions",
      previousSummary ? clipUtf8(previousSummary, 1024) : "- 이전 결정 사항을 유지한다.",
      "## Next Steps",
      "- 최신 사용자 요청에 대해 최종 답변 또는 편집 연산을 생성한다.",
      "## Critical Context",
      `- 압축된 메시지 수: ${items.length}건`,
    ];
    return sections.join("\n");
  }

  function stepByteSize(step) {
    if (!step || typeof step !== "object") return 0;
    let total = utf8Len(step.text || "");
    if (Array.isArray(step.toolResults)) {
      for (const tr of step.toolResults) {
        if (!tr || typeof tr !== "object") continue;
        if (typeof tr.output === "string") total += utf8Len(tr.output);
        else if (typeof tr.content === "string") total += utf8Len(tr.content);
      }
    }
    return total;
  }

  /**
   * 선제적 2단계 프루닝(PRUNE_PROTECT / PRUNE_MINIMUM 임계치 기반).
   * 최근 보호 구간(protectBytes) 바깥의 구형 도구 출력만 `[이전 도구 출력 생략]`으로 마스킹하되,
   * 회수 가능량이 minReclaimBytes 미만이면 프롬프트 캐시 접두 보존을 위해 생략한다.
   */
  function pruneLoopSteps(
    loopSteps,
    {
      protectBytes = PRUNE_PROTECT_BYTES,
      minReclaimBytes = PRUNE_MINIMUM_BYTES,
      maxTotalBytes = DEFAULT_MAX_LOOP_BYTES,
    } = {},
  ) {
    if (!Array.isArray(loopSteps) || loopSteps.length <= 2) {
      return { pruned: false, beforeBytes: 0, afterBytes: 0, reclaimedBytes: 0, maskedCount: 0 };
    }
    let totalBytes = 0;
    const sizes = loopSteps.map((step) => {
      const sz = stepByteSize(step);
      totalBytes += sz;
      return sz;
    });
    if (totalBytes <= maxTotalBytes) {
      return { pruned: false, beforeBytes: totalBytes, afterBytes: totalBytes, reclaimedBytes: 0, maskedCount: 0 };
    }

    // Protect the newest tail within `protectBytes` (always protecting at least the latest pair).
    let protectedTail = 0;
    let protectedFrom = loopSteps.length;
    for (let i = loopSteps.length - 1; i >= 0; i -= 1) {
      const keptCount = loopSteps.length - i;
      if (keptCount > 2 && protectedTail + sizes[i] > protectBytes) break;
      protectedFrom = i;
      protectedTail += sizes[i];
    }

    const candidates = [];
    let potentialReclaim = 0;
    for (let i = 0; i < protectedFrom; i += 1) {
      const step = loopSteps[i];
      if (!step || step.role !== "user") continue;
      const text = String(step.text || "");
      const hasUnprunedToolResults = Array.isArray(step.toolResults) && step.toolResults.some((tr) => {
        const out = String(tr?.output ?? tr?.content ?? "");
        return out.length > 0 && !out.startsWith(PRUNE_MASK_PREFIX);
      });
      if ((text.startsWith(PRUNE_MASK_PREFIX) || text.startsWith("[단계 영수증]")) && !hasUnprunedToolResults) continue;
      if (sizes[i] <= 256) continue;
      const digestSource = text || (Array.isArray(step.toolResults) ? step.toolResults.map((tr) => String(tr?.output ?? tr?.content ?? "")).join("\n") : "");
      const hash = sha256Hex(digestSource).slice(0, 12);
      const masked = `${PRUNE_MASK_PREFIX}: sha256=${hash} (${sizes[i]}B)]`;
      const resultSlots = Array.isArray(step.toolResults) ? step.toolResults.length : 0;
      const afterStepBytes = utf8Len(masked) * (1 + resultSlots);
      const saving = sizes[i] - afterStepBytes;
      if (saving > 0) {
        candidates.push({ index: i, masked, saving });
        potentialReclaim += saving;
      }
    }

    if (potentialReclaim < minReclaimBytes) {
      return { pruned: false, beforeBytes: totalBytes, afterBytes: totalBytes, reclaimedBytes: 0, maskedCount: 0 };
    }

    let reclaimed = 0;
    for (const c of candidates) {
      loopSteps[c.index].text = c.masked;
      if (typeof loopSteps[c.index].toolOutput === "string") {
        loopSteps[c.index].toolOutput = c.masked;
      }
      if (Array.isArray(loopSteps[c.index].toolResults)) {
        loopSteps[c.index].toolResults = loopSteps[c.index].toolResults.map((tr) => ({
          ...tr,
          output: c.masked,
          truncated: true,
        }));
      }
      reclaimed += c.saving;
    }
    return {
      pruned: reclaimed > 0,
      beforeBytes: totalBytes,
      afterBytes: Math.max(0, totalBytes - reclaimed),
      reclaimedBytes: reclaimed,
      maskedCount: candidates.length,
    };
  }

  /** 도구 출력 절단 시 모델이 페이지네이션·재조회할 수 있는 구조화 힌트를 생성한다. */
  function formatTruncationHint(name, args = {}, result = null) {
    const tool = String(name || "").trim();
    if (tool === "read_sheet_range") {
      const sheet = args?.sheet ? `sheet:"${String(args.sheet)}", ` : "";
      return `[출력 절단] 다음 구간 재조회: read_sheet_range(${sheet}range:"<다음 A1 범위>")`;
    }
    if (tool === "read_doc_blocks") {
      const nextStart = Math.max(0, (Number(args?.endIndex) || Number(args?.startIndex) || 0) + 1);
      const cursorPart = result?.nextCursor ? `, cursor:"${String(result.nextCursor)}"` : "";
      return `[출력 절단] 다음 구간 재조회: read_doc_blocks(startIndex:${nextStart}, endIndex:${nextStart + 39}${cursorPart})`;
    }
    if (tool === "read_hwp_table_rows") {
      const nextRow = Math.max(0, (Number(args?.startRow) || 0) + (Number(args?.rowCount) || 32));
      const cursorPart = result?.nextCursor ? `cursor:"${String(result.nextCursor)}"` : `startRow:${nextRow}, rowCount:32`;
      return `[출력 절단] 다음 행 재조회: read_hwp_table_rows(index:${Number(args?.index) || 0}, ${cursorPart})`;
    }
    if (tool === "read_base_records") {
      const nextOffset = Math.max(0, (Number(args?.offset) || 0) + (Number(args?.limit) || 25));
      return `[출력 절단] 다음 레코드 재조회: read_base_records(offset:${nextOffset}, limit:25)`;
    }
    if (tool === "read_slides") {
      const nextStart = Math.max(0, (Number(args?.start) || 0) + (Number(args?.count) || 5));
      return `[출력 절단] 다음 슬라이드 재조회: read_slides(start:${nextStart}, count:5)`;
    }
    return `[출력 절단] offset/range/cursor 인자를 좁혀 필요한 구간만 재조회`;
  }

  host.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__ = {
    PRUNE_PROTECT_BYTES,
    PRUNE_MINIMUM_BYTES,
    withFeedbackNote,
    sha256Hex,
    extractPinnedTaskConstraints,
    compactHistory,
    pruneLoopSteps,
    formatTruncationHint,
    truncateMiddleUtf8,
    isContextOverflowError,
    wrapCompactionSummary,
    extractPreviousSummary,
    buildDeterministicFallbackSummary,
    normalizeToolKey,
    summarizeOpTarget,
    createLoopCompactor,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
