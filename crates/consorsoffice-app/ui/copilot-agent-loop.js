// 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
// 커밋 67a968330f376e5b3791e2778caf27cd908c5781, src/freehand/runtime/agent.py:1602-1608, 1746-1752, 1817-1833
// (예산 미터, 문맥 초과 1회 자동 압축 복구, 빈 응답 무오염 재시도).
//
// WebView 주도 경량 멀티턴 읽기·검증 루프 (PD-074 이벤트 권한 불허 및 ipc_commands = 16 준수, PD-360).
// 최대 6턴(MAX_TURNS = 6) 및 누적 요청 바이트 상한(MAX_CUMULATIVE_BYTES)을 엄격히 강제하고,
// 온디맨드 읽기 도구(read_doc_blocks, read_sheet_range, find_sheet_cells, search_pdf_pages, read_base_records, read_slides)와
// 미리보기 제시 전 사후 검증 게이트(SLIDE·DOC layout_lint PD-258, SHEET 수식 오류 신규 발생 점검)를 수행한다.

(function (host) {
  "use strict";

  const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;
  const MAX_TURNS = 10;
  const MAX_LINT_RETRIES = 2;
  const MAX_EMPTY_RETRIES = 2;
  const MAX_REPAIR_RETRIES = 2;
  const MAX_TOTAL_LLM_CALLS = 14;
  const MAX_PARALLEL_READS = 4;
  const MAX_CUMULATIVE_BYTES = 24 * 1024 * 1024;
  const MAX_TOOL_OUTPUT_CHARS = 12000;
  const MAX_TOOL_OUTPUT_BYTES = 15000;
  const MAX_HISTORY_SEND = 16;
  const MAX_DRY_RUN_EVAL_CELLS = 10000;
  const DEFAULT_A4_CONTENT_W_PT = 481.89;
  const PT_PER_TWIP = 0.05;
  const SEVERE_SLIDE_OVERLAP_RATIO = 0.25;
  const DEFAULT_USAGE_LIMITS = Object.freeze({
    maxRequests: MAX_TOTAL_LLM_CALLS,
    maxToolCalls: 24,
    maxTotalTokens: 250000,
    maxCostNanoUsd: 500000000,
  });
  const FORMULA_TO_LITERAL_INTENT_RE = /(?:값으로\s*(?:변환|고정|치환|바꿔|복사)|수식\s*(?:제거|풀|삭제|없애)|상수로\s*변환|고정값|값만\s*남|paste\s+values|convert\s+(?:all\s+)?formulas?\s+to\s+values?|replace\s+formulas?\s+with\s+values?|hardcode\s+values?)/i;

  function isFormulaToLiteralIntent(promptText) {
    return FORMULA_TO_LITERAL_INTENT_RE.test(String(promptText || ""));
  }

  function normalizeUsageLimits(raw) {
    if (!raw || typeof raw !== "object") return { ...DEFAULT_USAGE_LIMITS };
    const pos = (v, fb) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : fb;
    };
    return {
      maxRequests: pos(raw.maxRequests ?? raw.requestLimit, DEFAULT_USAGE_LIMITS.maxRequests),
      maxToolCalls: pos(raw.maxToolCalls ?? raw.toolCallsLimit, DEFAULT_USAGE_LIMITS.maxToolCalls),
      maxTotalTokens: pos(raw.maxTotalTokens ?? raw.totalTokensLimit, DEFAULT_USAGE_LIMITS.maxTotalTokens),
      maxCostNanoUsd: pos(raw.maxCostNanoUsd ?? raw.costLimitNanoUsd, DEFAULT_USAGE_LIMITS.maxCostNanoUsd),
    };
  }

  function checkUsageLimitsExceeded(counts, usage, limits) {
    if (!limits) return null;
    if (counts.requests >= limits.maxRequests) {
      return {
        kind: "maxRequests",
        current: counts.requests,
        limit: limits.maxRequests,
        message: `요청 횟수 상한(${limits.maxRequests}회)에 도달해 작업을 중단했습니다.`,
      };
    }
    if (counts.toolCalls > limits.maxToolCalls) {
      return {
        kind: "maxToolCalls",
        current: counts.toolCalls,
        limit: limits.maxToolCalls,
        message: `도구 호출 상한(${limits.maxToolCalls}회)에 도달해 작업을 중단했습니다.`,
      };
    }
    const totalTokens = (Number(usage?.inputTokens) || 0) + (Number(usage?.outputTokens) || 0);
    if (totalTokens >= limits.maxTotalTokens) {
      return {
        kind: "maxTotalTokens",
        current: totalTokens,
        limit: limits.maxTotalTokens,
        message: `토큰 예산 상한(${limits.maxTotalTokens.toLocaleString("ko-KR")})에 도달해 작업을 중단했습니다.`,
      };
    }
    const costNano = Number(usage?.costNanoUsd) || 0;
    if (costNano >= limits.maxCostNanoUsd) {
      return {
        kind: "maxCostNanoUsd",
        current: costNano,
        limit: limits.maxCostNanoUsd,
        message: "비용 예산 상한에 도달해 작업을 중단했습니다.",
      };
    }
    return null;
  }
  const SMUGGLING_CHARS_RE = /(?:\uDB40[\uDC00-\uDC7F]|[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u034F\u180E])/g;
  const BOUNDARY_XML_TAG_RE = /([<\uFF1C\uFE64])(\s*\/?\s*(?:tool_result|document_context|attached_context|local_mcp_tools)\b)/gi;
  const PAGES_LOSS_LABEL_MAP = Object.freeze({
    "doc.add_comment": "메모",
    "doc.suggest_redline": "변경 내용 추적",
  });

  function stripSmugglingChars(text) {
    const str = String(text ?? "");
    return SMUGGLING_CHARS_RE.test(str) ? str.replace(SMUGGLING_CHARS_RE, "") : str;
  }

  function sanitizeToolResultPayload(text) {
    return stripSmugglingChars(text).replace(BOUNDARY_XML_TAG_RE, "&lt;$2");
  }

  function escapeToolResultBody(text) {
    return stripSmugglingChars(text)
      .replaceAll("\uFF1C", "&lt;")
      .replaceAll("\uFE64", "&lt;")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  }

  function escapeXmlAttr(text) {
    return escapeToolResultBody(text).replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  }

  function wrapToolResultXml(name, source, body) {
    const safeName = escapeXmlAttr(name || "tool");
    const safeSource = source === "mcp" ? "mcp" : "local";
    const safeBody = escapeToolResultBody(body);
    return `<tool_result name="${safeName}" source="${safeSource}" untrusted="true">\n${safeBody}\n</tool_result>`;
  }

  function lineMatchSimilarity(a, b) {
    const s1 = String(a || "").trim();
    const s2 = String(b || "").trim();
    if (s1 === s2) return 1;
    if (!s1 || !s2) return 0;
    const shortStr = s1.length <= s2.length ? s1 : s2;
    const longStr = s1.length > s2.length ? s1 : s2;
    let common = 0;
    const used = new Uint8Array(longStr.length);
    for (let i = 0; i < shortStr.length; i += 1) {
      const ch = shortStr[i];
      for (let j = 0; j < longStr.length; j += 1) {
        if (!used[j] && longStr[j] === ch) {
          used[j] = 1;
          common += 1;
          break;
        }
      }
    }
    return (2 * common) / (s1.length + s2.length);
  }

  /**
   * 4단계 폴백 구간 매처 (exact -> line-trimmed -> collapsed-whitespace -> block-anchor).
   * 유일하게 일치하는 경우에만 `{ matched: true, stage, start, end, matchedText }`를 돌려준다.
   */
  function findSpanWithFallback(text, search) {
    const src = String(text ?? "");
    const needle = String(search ?? "");
    if (!needle.trim()) return { matched: false };

    // Stage 1: exact
    const exactAt = src.indexOf(needle);
    if (exactAt >= 0) {
      if (src.indexOf(needle, exactAt + 1) >= 0) return { matched: false, ambiguous: true };
      return { matched: true, stage: "exact", start: exactAt, end: exactAt + needle.length, matchedText: needle };
    }

    // Build line offset table for Stage 2 & Stage 4
    const srcLines = [];
    let pos = 0;
    const rawLines = src.split("\n");
    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i];
      srcLines.push({ raw: line, trimmed: line.trim(), start: pos, end: pos + line.length });
      pos += line.length + 1;
    }
    const needleLines = needle.split("\n").map((l) => l.trim());

    // Stage 2: line-trimmed
    if (needleLines.length >= 1 && needleLines.length <= srcLines.length) {
      const hits = [];
      for (let i = 0; i <= srcLines.length - needleLines.length; i += 1) {
        let ok = true;
        for (let j = 0; j < needleLines.length; j += 1) {
          if (srcLines[i + j].trimmed !== needleLines[j]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          const start = srcLines[i].start;
          const end = srcLines[i + needleLines.length - 1].end;
          hits.push({ start, end });
          if (hits.length > 1) break;
        }
      }
      if (hits.length === 1) {
        return {
          matched: true,
          stage: "line-trimmed",
          start: hits[0].start,
          end: hits[0].end,
          matchedText: src.slice(hits[0].start, hits[0].end),
        };
      }
      if (hits.length > 1) return { matched: false, ambiguous: true };
    }

    // Stage 3: collapsed-whitespace (preserves char offset mapping back to `src`)
    const normChars = [];
    const normMap = [];
    let inWs = false;
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        if (!inWs && normChars.length > 0) {
          normChars.push(" ");
          normMap.push(i);
          inWs = true;
        }
      } else {
        normChars.push(ch);
        normMap.push(i);
        inWs = false;
      }
    }
    const normSrc = normChars.join("");
    const normNeedle = needle.trim().replace(/\s+/g, " ");
    if (normNeedle) {
      const nAt = normSrc.indexOf(normNeedle);
      if (nAt >= 0) {
        if (normSrc.indexOf(normNeedle, nAt + 1) >= 0) return { matched: false, ambiguous: true };
        const start = normMap[nAt];
        const lastNormIdx = nAt + normNeedle.length - 1;
        let end = normMap[lastNormIdx] + 1;
        if (end < start) end = start;
        return {
          matched: true,
          stage: "collapsed-whitespace",
          start,
          end,
          matchedText: src.slice(start, end),
        };
      }
    }

    // Stage 4: block-anchor (>=3 lines, exact first & last trimmed anchor lines + >=70% middle similarity)
    if (needleLines.length >= 3 && needleLines.length <= srcLines.length) {
      const firstAnchor = needleLines[0];
      const lastAnchor = needleLines[needleLines.length - 1];
      const hits = [];
      for (let i = 0; i <= srcLines.length - needleLines.length; i += 1) {
        if (srcLines[i].trimmed !== firstAnchor) continue;
        const endLineIdx = i + needleLines.length - 1;
        if (srcLines[endLineIdx].trimmed !== lastAnchor) continue;
        let simSum = 0;
        const midCount = needleLines.length - 2;
        for (let m = 1; m <= midCount; m += 1) {
          simSum += lineMatchSimilarity(srcLines[i + m].trimmed, needleLines[m]);
        }
        if (midCount === 0 || simSum / midCount >= 0.7) {
          hits.push({ start: srcLines[i].start, end: srcLines[endLineIdx].end });
          if (hits.length > 1) break;
        }
      }
      if (hits.length === 1) {
        return {
          matched: true,
          stage: "block-anchor",
          start: hits[0].start,
          end: hits[0].end,
          matchedText: src.slice(hits[0].start, hits[0].end),
        };
      }
      if (hits.length > 1) return { matched: false, ambiguous: true };
    }

    return { matched: false };
  }

  function lintHwpMultiPageTable(spec) {
    const rowCount = Math.max(0, Number(spec?.rowCount) || 0);
    const isMultiPageCandidate = rowCount >= 15 || Number(spec?.estimatedPages || 0) > 1;
    const issues = [];
    if (!isMultiPageCandidate) return { ok: true, isMultiPageCandidate: false, issues };
    if (spec?.treatAsChar === true || spec?.inline === true) {
      issues.push("다중 쪽 표(15행 이상)에는 글자처럼 취급(inline/treatAsChar)을 끌 것을 권장합니다.");
    }
    if (String(spec?.pageBreak || "").toLowerCase() === "none" || spec?.preserveLayout === false) {
      issues.push("다중 쪽 표(15행 이상)는 쪽 경계 셀 나누기(preserveLayout=true)가 필요합니다.");
    }
    if (spec?.hasHeaderRow !== false && spec?.repeatHeader === false) {
      issues.push("다중 쪽 표(15행 이상)에는 제목 행 반복(repeatHeader=true)을 설정해야 합니다.");
    }
    return { ok: issues.length === 0, isMultiPageCandidate: true, issues };
  }

  function isSlideContentElement(el) {
    const k = String(el?.kind || "").toLowerCase();
    return k === "textbox" || k === "chart" || k === "table" || (k === "shape" && String(el?.text || "").trim() !== "");
  }

  function detectSevereSlideOverlaps(deck, autoPlacedIds = null) {
    const blocking = [];
    const warnings = [];
    for (let sIdx = 0; sIdx < (deck?.length || 0); sIdx += 1) {
      const els = Array.isArray(deck[sIdx]?.elements) ? deck[sIdx].elements.filter(isSlideContentElement) : [];
      for (let i = 0; i < els.length; i += 1) {
        const a = els[i];
        const ax = Number(a.x), ay = Number(a.y), aw = Number(a.w), ah = Number(a.h);
        if (![ax, ay, aw, ah].every(Number.isFinite) || aw <= 0 || ah <= 0) continue;
        for (let j = i + 1; j < els.length; j += 1) {
          const b = els[j];
          const bx = Number(b.x), by = Number(b.y), bw = Number(b.w), bh = Number(b.h);
          if (![bx, by, bw, bh].every(Number.isFinite) || bw <= 0 || bh <= 0) continue;
          const ix = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
          const iy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
          if (ix <= 0 || iy <= 0) continue;
          const inter = ix * iy;
          const minArea = Math.min(aw * ah, bw * bh);
          if (minArea > 0 && inter / minArea >= SEVERE_SLIDE_OVERLAP_RATIO) {
            const pct = Math.round((inter / minArea) * 100);
            const msg = `슬라이드 ${sIdx + 1} 개체 '${a.id || a.kind}'와 '${b.id || b.kind}'가 ${pct}% 겹쳐 가독성이 손상되었습니다.`;
            const isAuto = Boolean(autoPlacedIds && (autoPlacedIds.has(String(a.id || "")) || autoPlacedIds.has(String(b.id || ""))));
            if (isAuto) warnings.push(msg);
            else blocking.push(msg);
          }
        }
      }
    }
    return { blocking, warnings };
  }

  function utf8ByteLength(str) {
    const text = String(str ?? "");
    if (UTF8_ENCODER) return UTF8_ENCODER.encode(text).byteLength;
    return text.length * 3;
  }

  function normalizeIssueSignature(it) {
    const kind = String(it?.kind || "lint");
    const msg = String(it?.message || "").replace(/\(블록 \d+\)/g, "(블록 *)");
    return `${kind}\u0000${msg}`;
  }

  function countIssueSignatures(issues) {
    const counts = new Map();
    for (const it of issues) {
      if (!it || !it.message) continue;
      const sig = normalizeIssueSignature(it);
      counts.set(sig, (counts.get(sig) || 0) + 1);
    }
    return counts;
  }

  function diffNewLintIssues(baseIssues, afterIssues) {
    const baseCounts = countIssueSignatures(baseIssues);
    const seenCounts = new Map();
    const added = [];
    for (const it of afterIssues) {
      if (!it || !it.message) continue;
      const sig = normalizeIssueSignature(it);
      const nextCount = (seenCounts.get(sig) || 0) + 1;
      seenCounts.set(sig, nextCount);
      if (nextCount > (baseCounts.get(sig) || 0)) {
        added.push(String(it.message));
      }
    }
    return added;
  }

  const LINT_BASELINE_CACHE = new WeakMap();

  function lintCacheFor(ctx, fallback) {
    const scope = typeof ctx?.invokeIpc === "function" ? ctx.invokeIpc : fallback;
    if (!scope || (typeof scope !== "object" && typeof scope !== "function")) return null;
    let byKind = LINT_BASELINE_CACHE.get(scope);
    if (!byKind) {
      byKind = new Map();
      LINT_BASELINE_CACHE.set(scope, byKind);
    }
    return byKind;
  }

  function cachedLintBaseline(cache, kind, key, lintApi) {
    const entry = cache?.get(kind);
    return entry && entry.key === key && entry.lintApi === lintApi ? entry.issues : null;
  }

  function storeLintBaseline(cache, kind, key, lintApi, issues) {
    cache?.set(kind, { key, lintApi, issues });
    return issues;
  }

  function slideLintPayload(ctx) {
    const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    return codec?.serializeDeckPayload?.(ctx.slideDeckState, ctx.document) || { slides: ctx.slideDeckState };
  }

  async function collectSlideLintIssues(ctx, lintApi, precomputedPayload = null) {
    const merged = [];
    const seen = new Set();
    const pushIssue = (it) => {
      if (!it || !it.message) return;
      const key = `${it.kind || ""}:${it.targetId || ""}:${it.message}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(it);
    };
    for (const it of lintApi?.lintWorkspaceSync?.()?.issues || []) pushIssue(it);
    if (typeof ctx.invokeIpc === "function") {
      try {
        const slidePayload = precomputedPayload || slideLintPayload(ctx);
        const res = await ctx.invokeIpc("convert_document_format", JSON.stringify({
          action: "inspect",
          sourceFormat: "pptx",
          ...slidePayload,
        }));
        for (const it of res?.layoutLint?.issues || []) pushIssue(it);
      } catch {
        // IPC 미구현 모의 환경에서는 로컬 layout_lint 결과만 사용한다.
      }
    }
    return merged;
  }

  function docContentWidthPt(editor) {
    const frame = host.__CONSORSOFFICE_SAVE_PAYLOAD__?.collectPageFrame?.(editor);
    if (frame?.margins) {
      const paperW = frame.orientation === "landscape" ? 841.89 : 595.28;
      return Math.max(36, paperW - (Number(frame.margins.left) + Number(frame.margins.right)) * PT_PER_TWIP);
    }
    return DEFAULT_A4_CONTENT_W_PT;
  }

  function tableExplicitWidthPt(tableEl) {
    const rawTwips = String(tableEl.dataset?.eoColWidths || "").trim();
    if (!rawTwips) return 0;
    const parts = rawTwips.split(",").map((v) => Number(v.trim())).filter((n) => Number.isFinite(n) && n > 0);
    return parts.length > 0 ? parts.reduce((a, b) => a + b, 0) * PT_PER_TWIP : 0;
  }

  async function collectDocContainerLintIssues(container, ctx, lintApi) {
    const merged = [];
    const seen = new Set();
    const pushIssue = (it) => {
      if (!it || !it.message) return;
      const key = `${it.kind || ""}:${it.targetId || ""}:${it.message}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(it);
    };
    const hasToken = lintApi?.containsTemplateToken || ((s) => /\{\{[^}\r\n]{1,64}\}\}/.test(String(s || "")));
    const contentWPt = docContentWidthPt(container);
    const blocks = ctx.docBlocksOf ? ctx.docBlocksOf(container) : Array.from(container.children || []);
    blocks.forEach((el, idx) => {
      const tag = String(el?.tagName || "").toUpperCase();
      const txt = String(el?.textContent || "");
      if (tag === "TABLE") {
        const wPt = tableExplicitWidthPt(el);
        const firstRowCols = el.querySelector?.("tr")?.cells?.length || 0;
        if (wPt > contentWPt + 1) {
          pushIssue({ kind: "overflow", targetId: `table-${idx}`, message: `표(블록 ${idx}) 전체 열 너비(${wPt.toFixed(1)}pt)가 본문 폭(${contentWPt.toFixed(1)}pt)을 초과합니다.` });
        } else if (firstRowCols * 48 > contentWPt + 1) {
          pushIssue({ kind: "overflow", targetId: `table-${idx}`, message: `표(블록 ${idx}) 열 개수(${firstRowCols}열)가 본문 가용 폭(${contentWPt.toFixed(1)}pt)을 초과합니다.` });
        }
        const cells = Array.from(el.querySelectorAll?.("td, th") || []);
        if (cells.length > 0 && cells.every((c) => !String(c.textContent || "").trim())) {
          pushIssue({ kind: "emptyPlaceholder", targetId: `table-${idx}`, message: `표(블록 ${idx})의 모든 셀이 비어 있습니다.` });
        } else if (cells.some((c) => hasToken(c.textContent))) {
          pushIssue({ kind: "emptyPlaceholder", targetId: `table-${idx}`, message: `표(블록 ${idx}) 셀에 치환되지 않은 템플릿 자리표시자가 있습니다.` });
        }
      } else if (/^H[1-6]$/.test(tag) && !txt.trim()) {
        pushIssue({ kind: "emptyPlaceholder", targetId: `block-${idx}`, message: `제목 문단(블록 ${idx})이 비어 있습니다.` });
      } else if (txt.trim() && hasToken(txt)) {
        pushIssue({ kind: "emptyPlaceholder", targetId: `block-${idx}`, message: `문단(블록 ${idx})에 치환되지 않은 템플릿 자리표시자가 있습니다.` });
      }
    });
    const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;
    if (typeof ctx.invokeIpc === "function" && savePayload?.collectDocBlocks) {
      try {
        const serializedBlocks = savePayload.collectDocBlocks(container);
        const pageFrame = savePayload.collectPageFrame?.(container);
        const pageSetup = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__?.payloadOf?.(container.dataset?.eoPage, container.dataset?.eoWordMeta);
        const res = await ctx.invokeIpc("convert_document_format", JSON.stringify({
          action: "inspect",
          sourceFormat: "docx",
          blocks: serializedBlocks,
          ...(pageFrame || {}),
          ...(pageSetup || {}),
        }));
        for (const it of res?.layoutLint?.issues || []) pushIssue(it);
      } catch {
        // IPC 미구현 모의 환경에서는 로컬 layout_lint 결과만 사용한다.
      }
    }
    return merged;
  }

  function applyDocOpsToClone(clone, operations, ctx) {
    const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
    for (const op of operations) {
      const kind = String(op?.op || op?.type || op?.kind || "").trim();
      const existing = ctx.docBlocksOf ? ctx.docBlocksOf(clone) : Array.from(clone.children || []);
      if (kind === "doc.scrub_pii") continue;
      if (kind === "doc.suggest_redline") {
        const idx = Number(op?.paragraphIndex ?? op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("변경 제안 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const targetSpan = String(op?.targetSpan ?? op?.target_span ?? "");
        const replacement = String(op?.replacement ?? "");
        const cur = docHtml?.plainActiveTextOfBlock ? docHtml.plainActiveTextOfBlock(existing[idx]) : String(existing[idx].textContent || "");
        const match = findSpanWithFallback(cur, targetSpan);
        if (!match.matched) {
          throw new Error("변경 제안 대상 문구(targetSpan)를 문단에서 유일하게 찾을 수 없습니다.");
        }
        existing[idx].textContent = cur.slice(0, match.start) + replacement + cur.slice(match.end);
        continue;
      }
      if (kind === "doc.add_comment") {
        const idx = Number(op?.paragraphIndex ?? op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("메모 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const targetSpan = String(op?.targetSpan ?? op?.target_span ?? "");
        const commentText = String(op?.text ?? "").trim();
        if (!commentText) throw new Error("메모 본문(text)이 비어 있습니다.");
        const cur = docHtml?.plainActiveTextOfBlock ? docHtml.plainActiveTextOfBlock(existing[idx]) : String(existing[idx].textContent || "");
        const match = findSpanWithFallback(cur, targetSpan);
        if (!match.matched) {
          throw new Error("메모 대상 문구(targetSpan)를 문단에서 유일하게 찾을 수 없습니다.");
        }
        continue;
      }
      if (kind === "doc.table_patch_rows") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("표 행 패치 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const targetEl = existing[idx];
        const tableEl = String(targetEl?.tagName || "").toUpperCase() === "TABLE" ? targetEl : targetEl?.querySelector?.("table");
        if (!tableEl) throw new Error("지정한 문단에 편집할 표가 없습니다.");
        const rows = Array.isArray(op?.rows) ? op.rows : [];
        if (rows.length === 0 || rows.length > 256) throw new Error("표 행 패치 행 수가 허용 범위를 벗어났습니다.");
        continue;
      }
      if (kind === "doc.format_span") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("글자 서식 대상 문단 번호가 범위를 벗어났습니다.");
        }
        if (!op?.format || typeof op.format !== "object" || Array.isArray(op.format) || Object.keys(op.format).length === 0) {
          throw new Error("글자 서식 속성이 비어 있습니다.");
        }
        const cur = String(existing[idx].textContent || "");
        if (typeof op.search === "string" && op.search) {
          if (!findSpanWithFallback(cur, op.search).matched) {
            throw new Error("글자 서식 대상 문구를 문단에서 찾을 수 없습니다.");
          }
        } else if (op.start !== undefined || op.end !== undefined) {
          const s = Number(op.start), e = Number(op.end);
          if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s || e > cur.length) {
            throw new Error("글자 서식 start/end 범위가 올바르지 않습니다.");
          }
        }
        continue;
      }
      if (kind === "doc.format_paragraph") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("문단 서식 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const fmt = op?.format && typeof op.format === "object" && !Array.isArray(op.format) ? op.format : null;
        if (!fmt || Object.keys(fmt).length === 0) {
          throw new Error("문단 서식 속성이 비어 있습니다.");
        }
        if (fmt.alignment !== undefined) {
          const al = String(fmt.alignment).toLowerCase();
          if (al !== "left" && al !== "center" && al !== "right" && al !== "justify") {
            throw new Error("지원하지 않는 문단 정렬입니다: " + String(fmt.alignment));
          }
        }
        if (fmt.lineSpacing !== undefined) {
          const rawLs = Number(fmt.lineSpacing);
          const valid = Number.isFinite(rawLs)
            && ((rawLs >= 50 && rawLs <= 1000) || (rawLs >= 0.5 && rawLs <= 5));
          if (!valid) {
            throw new Error("줄 간격이 허용 범위를 벗어났습니다.");
          }
        }
        continue;
      }
      if (kind !== "doc.append" && kind !== "doc.replace_paragraphs" && kind !== "doc.replace_span") continue;
      if (kind === "doc.replace_span") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("대상을 찾을 수 없는 문단 인덱스입니다.");
        }
        const targetEl = existing[idx];
        const rawSearch = String(op?.search ?? "");
        const cleanReplace = String(op?.replace ?? "");
        const cur = docHtml?.plainActiveTextOfBlock ? docHtml.plainActiveTextOfBlock(targetEl) : String(targetEl.textContent || "");
        const match = findSpanWithFallback(cur, rawSearch);
        if (!match.matched) {
          throw new Error("부분 치환 대상 문구를 유일하게 찾을 수 없습니다.");
        }
        if (docHtml?.replaceSpanWithTrackChanges) {
          docHtml.replaceSpanWithTrackChanges(ctx.document, clone, targetEl, match.matchedText, cleanReplace);
        } else {
          targetEl.textContent = cur.slice(0, match.start) + cleanReplace + cur.slice(match.end);
        }
        continue;
      }
      if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
        for (const rep of op.replacements) {
          const idx = Number(rep?.index);
          if (!Number.isInteger(idx) || idx < 0) continue;
          const nextEl = ctx.buildDocBlockElement(ctx.document, String(rep?.text ?? ""));
          if (!nextEl) continue;
          if (idx < existing.length && (existing[idx]?.parentNode === clone || existing[idx]?.parentElement === clone)) {
            clone.insertBefore(nextEl, existing[idx]);
            existing[idx].remove();
          } else {
            clone.appendChild(nextEl);
          }
        }
        continue;
      }
      const items = Array.isArray(op.blocks)
        ? op.blocks
        : Array.isArray(op.paragraphs)
          ? op.paragraphs
          : op.text !== undefined ? [String(op.text)] : [];
      if (kind === "doc.replace_paragraphs") {
        const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
        const end = Number.isInteger(op.endIndex) ? Math.min(existing.length, op.endIndex + 1) : existing.length;
        const anchor = existing[end] || null;
        for (let i = start; i < end; i += 1) existing[i]?.remove();
        for (const item of items) {
          const el = ctx.buildDocBlockElement(ctx.document, item);
          if (el) clone.insertBefore(el, anchor);
        }
      } else {
        if (existing.length === 1 && String(existing[0].textContent || "").trim() === "") {
          existing[0].remove();
        }
        for (const item of items) {
          const el = ctx.buildDocBlockElement(ctx.document, item);
          if (el) clone.appendChild(el);
        }
      }
    }
  }

  async function verifyProposedOperations(mod, operations, ctx) {
    if (!Array.isArray(operations) || operations.length === 0) return { ok: true, issues: [] };
    const lintApi = host.__CONSORSOFFICE_LAYOUT_LINT__;
    const newIssues = [];

    if (mod === "SLIDE") {
      const slidePayload = slideLintPayload(ctx);
      const slideCache = lintCacheFor(ctx, ctx.slideDeckState);
      const slideBaseKey = JSON.stringify(slidePayload);
      let baseIssues = cachedLintBaseline(slideCache, "SLIDE", slideBaseKey, lintApi);
      if (!baseIssues) {
        baseIssues = storeLintBaseline(slideCache, "SLIDE", slideBaseKey, lintApi, await collectSlideLintIssues(ctx, lintApi, slidePayload));
      }
      const savedDeck = JSON.parse(JSON.stringify(ctx.slideDeckState));
      const baseOverlaps = detectSevereSlideOverlaps(ctx.slideDeckState).blocking;
      const autoPlacedIds = new Set();
      let slideWarnings = [];
      try {
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          if (kind === "slide.delete") {
            if (ctx.slideDeckState.length <= 1) {
              throw new Error("마지막 슬라이드는 삭제할 수 없습니다.");
            }
            const delIdx = Number.isInteger(op.index) ? op.index : Number(op.slideIndex);
            if (!Number.isInteger(delIdx) || delIdx < 0 || delIdx >= ctx.slideDeckState.length) {
              throw new Error("삭제할 슬라이드 번호가 범위를 벗어났습니다.");
            }
            ctx.slideDeckState.splice(delIdx, 1);
            continue;
          }
          if (kind === "slide.reorder") {
            const fIdx = Number(op.fromIndex);
            const tIdx = Number(op.toIndex);
            if (!Number.isInteger(fIdx) || !Number.isInteger(tIdx) || fIdx < 0 || fIdx >= ctx.slideDeckState.length || tIdx < 0 || tIdx >= ctx.slideDeckState.length) {
              throw new Error("슬라이드 이동 인덱스가 범위를 벗어났습니다.");
            }
            if (fIdx !== tIdx) {
              const [moved] = ctx.slideDeckState.splice(fIdx, 1);
              ctx.slideDeckState.splice(tIdx, 0, moved);
            }
            continue;
          }
          if (kind === "slide.update_element") {
            const sIdx = Number.isInteger(op.index) ? op.index : Number(op.slideIndex);
            if (!Number.isInteger(sIdx) || sIdx < 0 || sIdx >= ctx.slideDeckState.length) {
              throw new Error("수정할 슬라이드 번호가 범위를 벗어났습니다.");
            }
            const elId = String(op.elementId || "").trim();
            const found = (ctx.slideDeckState[sIdx]?.elements || []).find((e) => e && String(e.id || "") === elId);
            if (!found) throw new Error("수정할 슬라이드 개체를 찾을 수 없습니다: " + elId);
            if (op.text !== undefined) found.text = String(op.text);
            if (op.x !== undefined && Number.isFinite(Number(op.x))) found.x = Number(op.x);
            if (op.y !== undefined && Number.isFinite(Number(op.y))) found.y = Number(op.y);
            if (op.w !== undefined && Number.isFinite(Number(op.w)) && Number(op.w) > 0) found.w = Number(op.w);
            if (op.h !== undefined && Number.isFinite(Number(op.h)) && Number(op.h) > 0) found.h = Number(op.h);
            continue;
          }
          if (kind === "slide.delete_element" || kind === "slide.update_table_cell" || kind === "slide.set_theme_background") {
            ctx.executeSlideOperation?.(kind, op, []);
            continue;
          }
          if (kind === "slide.add" || kind === "slide.update" || kind === "slide.add_element") {
            const targetIdx = Number.isInteger(op.index) ? op.index : (Number.isInteger(op.slideIndex) ? op.slideIndex : 0);
            const beforeLen = Array.isArray(ctx.slideDeckState[targetIdx]?.elements) ? ctx.slideDeckState[targetIdx].elements.length : 0;
            const hasExplicitCoords = kind === "slide.add_element"
              ? (op?.element && Number.isFinite(Number(op.element.x)) && Number.isFinite(Number(op.element.y)))
              : true;
            ctx.executeSlideOperation(kind, op, []);
            if (kind === "slide.add_element" && !hasExplicitCoords) {
              const afterEls = ctx.slideDeckState[targetIdx]?.elements || [];
              for (let k = beforeLen; k < afterEls.length; k += 1) {
                if (afterEls[k]?.id) autoPlacedIds.add(String(afterEls[k].id));
              }
            }
          }
        }
        const afterIssues = await collectSlideLintIssues(ctx, lintApi);
        const clearsBody = operations.some((op) => {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          return kind === "slide.update"
            && (op.body === "" || op.lower === "" || (Array.isArray(op.bullets) && op.bullets.length === 0));
        });
        const emptyBodyOnly = (issue) => {
          const text = typeof issue === "string" ? issue : String(issue?.message || "");
          const trimmed = text.trim();
          if (/^슬라이드 \d+ 개체 '.+'(?:와 '.+')?가 .+겹쳤습니다\.$/.test(trimmed)) return true;
          if (clearsBody) return false;
          return /^슬라이드 \d+의? 본문(?: 영역)?이 비어 있습니다\.$/.test(trimmed);
        };
        newIssues.push(...diffNewLintIssues(baseIssues, afterIssues).filter((issue) => !emptyBodyOnly(issue)));
        const afterOverlapRes = detectSevereSlideOverlaps(ctx.slideDeckState, autoPlacedIds);
        slideWarnings = afterOverlapRes.warnings;
        for (const msg of afterOverlapRes.blocking) {
          if (!baseOverlaps.includes(msg)) newIssues.push(msg);
        }
        const criticApi = host.__CONSORSOFFICE_COPILOT_SLIDE_CRITIC__;
        if (criticApi?.critiqueSlideDeck) {
          const touchedSlideIndices = [...new Set(operations
            .map((op) => (Number.isInteger(op?.index) ? op.index : Number.isInteger(op?.slideIndex) ? op.slideIndex : null))
            .filter((idx) => idx !== null && idx >= 0 && idx < ctx.slideDeckState.length))];
          if (touchedSlideIndices.length > 0) {
            const stageSizeOf = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__?.stageSizeOf;
            const beforeCritic = criticApi.critiqueSlideDeck(savedDeck, { stageSizeOf, targetSlideIndices: touchedSlideIndices });
            const afterCritic = criticApi.critiqueSlideDeck(ctx.slideDeckState, { stageSizeOf, targetSlideIndices: touchedSlideIndices });
            const baseKeys = new Set(beforeCritic.issues.map((i) => `${i.slideIndex}:${i.elementId}:${i.code}`));
            for (const item of afterCritic.issues) {
              const key = `${item.slideIndex}:${item.elementId}:${item.code}`;
              if (!baseKeys.has(key) && (item.code === "min_font_size" || item.code === "low_contrast" || item.code === "text_overflow")) {
                newIssues.push(`${item.message} (${item.fixHint})`);
              }
            }
          }
        }
      } catch (err) {
        newIssues.push(String(err?.message || err));
      } finally {
        ctx.slideDeckState.splice(0, ctx.slideDeckState.length, ...savedDeck);
      }
      return { ok: newIssues.length === 0, issues: newIssues, ...(slideWarnings.length > 0 ? { warnings: slideWarnings } : {}) };
    }

    if (mod === "HWP") {
      const snap = ctx.getHwpSnapshot?.();
      if (!snap) return { ok: true, issues: [] };
      const total = Number(snap.totalParagraphs || 0);
      const byIndex = snap.byIndex instanceof Map ? snap.byIndex : new Map();
      const ALLOWED_INLINE_TAGS = /^(?:strong|b|em|i|u|s|del|strike|mark|span|font|a|sub|sup|h[1-6]|br)$/i;
      const unsupportedTagIn = (text) => {
        const raw = String(text || "");
        if (!raw.includes("<")) return "";
        const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;
        for (const match of raw.matchAll(re)) {
          if (!ALLOWED_INLINE_TAGS.test(match[1])) return match[1];
        }
        return "";
      };
      const CHAR_KEYS = new Set(["bold", "italic", "underline", "strikethrough", "strike", "fontSize", "fontSizePt", "fontName", "fontFamily", "textColor", "color", "shadeColor", "highlight", "backgroundColor", "underlineType", "underlineColor", "strikeColor", "superscript", "subscript", "kerning", "emboss", "engrave", "outlineType", "shadowType", "shadowColor", "shadowOffsetX", "shadowOffsetY", "emphasisDot", "underlineShape", "strikeShape"]);
      const PARA_KEYS = new Set(["alignment", "lineSpacing", "lineSpacingType", "indent", "marginLeft", "marginRight", "spacingBefore", "spacingAfter", "headType", "paraLevel", "numberingId", "widowOrphan", "keepWithNext", "keepLines", "pageBreakBefore", "verticalAlign"]);
      const formatIssue = (format, keys, label) => {
        if (!format || typeof format !== "object" || Array.isArray(format)) return `${label} 형식이 올바르지 않습니다.`;
        const names = Object.keys(format);
        if (names.length === 0) return `${label} 속성이 비어 있습니다.`;
        const bad = names.find((k) => !keys.has(k));
        return bad ? `${label}에 허용되지 않은 속성 '${bad}'가 있습니다.` : "";
      };
      const blockIssue = (item, idx) => {
        if (typeof item === "string") {
          const bad = unsupportedTagIn(item);
          return bad ? `HWP 문단 [${idx}]에 지원하지 않는 태그 <${bad}>가 있습니다.` : "";
        }
        if (!item || typeof item !== "object") return "";
        const table = item.table && typeof item.table === "object" ? item.table : (item.rows !== undefined ? item : null);
        if (table) {
          const rows = Array.isArray(table.rows) ? table.rows : null;
          if (!rows || rows.length === 0 || rows.length > 64) return `HWP 문단 [${idx}] 표 행 개수가 허용 범위를 벗어났습니다.`;
          for (const row of rows) {
            if (!Array.isArray(row) || row.length === 0 || row.length > 32) return `HWP 문단 [${idx}] 표 열 개수가 허용 범위를 벗어났습니다.`;
            for (const cell of row) {
              if (typeof cell !== "string" || cell.length > 8192) return `HWP 문단 [${idx}] 표 셀 글자가 허용 범위를 벗어났습니다.`;
              const bad = unsupportedTagIn(cell);
              if (bad) return `HWP 문단 [${idx}] 표 셀에 지원하지 않는 태그 <${bad}>가 있습니다.`;
            }
          }
          return "";
        }
        const texts = [];
        if (typeof item.text === "string") texts.push(item.text);
        if (Array.isArray(item.items)) for (const entry of item.items) texts.push(typeof entry === "string" ? entry : String(entry?.text ?? entry ?? ""));
        for (const text of texts) {
          const bad = unsupportedTagIn(text);
          if (bad) return `HWP 문단 [${idx}]에 지원하지 않는 태그 <${bad}>가 있습니다.`;
        }
        return "";
      };
      const docTableIssue = (op, entry, idx) => {
        const action = String(op?.action || "");
        const allowed = ["create", "replace_cell", "format_cell", "insert_row", "delete_row", "insert_column", "delete_column", "merge_cells", "split_cell"];
        if (!allowed.includes(action)) return `HWP doc.table(index=${idx}): 지원하지 않는 작업 '${action}'입니다.`;
        if (action === "create") {
          const rows = Number(op?.rows);
          const cols = Number(op?.cols);
          if (!Number.isInteger(rows) || rows < 1 || rows > 64 || !Number.isInteger(cols) || cols < 1 || cols > 32) {
            return `HWP doc.table(index=${idx}): 표 크기가 허용 범위를 벗어났습니다.`;
          }
          if (typeof entry?.text === "string" && entry.text.trim() !== "") {
            return `HWP doc.table(index=${idx}): 표를 만들 문단이 비어 있지 않습니다.`;
          }
          if (Array.isArray(op?.cells)) {
            if (op.cells.length !== rows || op.cells.some((row) => !Array.isArray(row) || row.length !== cols)) {
              return `HWP doc.table(index=${idx}): 표 셀 배열 모양이 ${rows}×${cols}와 다릅니다.`;
            }
            for (const row of op.cells) for (const cell of row) {
              const bad = unsupportedTagIn(cell);
              if (bad) return `HWP doc.table(index=${idx}): 표 셀에 지원하지 않는 태그 <${bad}>가 있습니다.`;
            }
          }
          return "";
        }
        const tables = Array.isArray(entry?.tables) ? entry.tables : null;
        if (tables && tables.length === 0) return `HWP doc.table(index=${idx}): 해당 문단에 표가 없습니다.`;
        if (tables) {
          const control = Number(op?.controlIndex ?? 0);
          const table = tables.find((t) => Number(t?.controlIndex) === control);
          if (!table) return `HWP doc.table(index=${idx}): 표 컨트롤 ${control}을 찾을 수 없습니다.`;
          const rows = Number(table.rowCount) || 0;
          const cols = Number(table.colCount) || 0;
          if (action === "replace_cell" || action === "format_cell") {
            if (op?.cellIndex !== undefined) {
              const cellIndex = Number(op.cellIndex);
              const cellCount = Number.isInteger(Number(table.cellCount)) ? Number(table.cellCount) : rows * cols;
              if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= cellCount) {
                return `HWP doc.table(index=${idx}): 셀 번호 ${op.cellIndex}가 표 범위를 벗어났습니다.`;
              }
            } else {
              const r = Number(op?.row);
              const c = Number(op?.col);
              if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= rows || c >= cols) {
                return `HWP doc.table(index=${idx}): 셀 위치 (${op?.row},${op?.col})가 표 범위를 벗어났습니다.`;
              }
            }
          } else if (action === "merge_cells") {
            const sr = Number(op?.startRow), sc = Number(op?.startCol), er = Number(op?.endRow), ec = Number(op?.endCol);
            if (![sr, sc, er, ec].every(Number.isInteger) || sr < 0 || sc < 0 || sr > er || sc > ec || er >= rows || ec >= cols) {
              return `HWP doc.table(index=${idx}): 셀 병합 범위가 표 범위를 벗어났습니다.`;
            }
          } else if (action === "split_cell") {
            const r = Number(op?.row), c = Number(op?.col);
            if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= rows || c >= cols) {
              return `HWP doc.table(index=${idx}): 표 줄/칸 위치가 표 범위를 벗어났습니다.`;
            }
          } else if (action.includes("row")) {
            const r = Number(op?.row);
            if (!Number.isInteger(r) || r < 0 || r >= rows) {
              return `HWP doc.table(index=${idx}): 표 줄 위치가 표 범위를 벗어났습니다.`;
            }
          } else {
            const c = Number(op?.col);
            if (!Number.isInteger(c) || c < 0 || c >= cols) {
              return `HWP doc.table(index=${idx}): 표 칸 위치가 표 범위를 벗어났습니다.`;
            }
          }
        }
        if (action === "replace_cell") {
          const texts = Array.isArray(op?.paragraphs)
            ? op.paragraphs
            : typeof op?.text === "string" ? [op.text] : [];
          for (const text of texts) {
            if (typeof text !== "string") return `HWP doc.table(index=${idx}): 셀 문단이 문자열이 아닙니다.`;
            const bad = unsupportedTagIn(text);
            if (bad) return `HWP doc.table(index=${idx}): 표 셀에 지원하지 않는 태그 <${bad}>가 있습니다.`;
          }
        }
        return "";
      };
      const hasHtmlTag = (text) => /<\/?[a-z][a-z0-9]*\b[^>]*>/i.test(String(text || ""));
      // 아래에 삽입으로 제안을 넘길 수 있으면 개체가 든 문단도 막지 않는다. 제자리 교체는 적용 직전 검사(`forInsertBelow: false`)가 막는다.
      const insertBelowAllowed = ctx.forInsertBelow === true;
      for (const op of operations) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "doc.replace_span") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const entry = byIndex.get(idx);
          if (entry?.hasControls && !insertBelowAllowed) {
            newIssues.push(`HWP 문단 [${idx}]에는 표·그림 등 개체가 있어 부분 치환할 수 없습니다.`);
            continue;
          }
          const search = String(op?.search ?? "");
          const replace = String(op?.replace ?? "");
          if (!search.trim()) {
            newIssues.push(`HWP doc.replace_span(index=${idx}): search가 비어 있습니다.`);
            continue;
          }
          const badTag = unsupportedTagIn(replace);
          if (badTag) {
            newIssues.push(`HWP doc.replace_span(index=${idx}): 지원하지 않는 태그 <${badTag}>가 있습니다.`);
            continue;
          }
          if (entry && typeof entry.text === "string") {
            const at = entry.text.indexOf(search);
            if (at < 0) {
              newIssues.push(`HWP doc.replace_span(index=${idx}): search='${search.slice(0, 40)}'를 찾지 못했습니다.`);
            } else if (entry.text.indexOf(search, at + 1) >= 0) {
              newIssues.push(`HWP doc.replace_span(index=${idx}): search='${search.slice(0, 40)}'가 여러 번 일치합니다.`);
            }
          }
        } else if (kind === "doc.replace_paragraphs") {
          if (Array.isArray(op.replacements)) {
            for (const rep of op.replacements) {
              const idx = Number(rep?.index);
              if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
                newIssues.push(`HWP doc.replace_paragraphs: 인덱스 ${rep?.index} 범위 초과(0..${total})`);
                continue;
              }
              if (byIndex.get(idx)?.hasControls && !insertBelowAllowed) {
                newIssues.push(`HWP 문단 [${idx}] 개체 포함 문단은 수정할 수 없습니다.`);
              }
              const badTag = unsupportedTagIn(rep?.text);
              if (badTag) newIssues.push(`HWP 문단 [${idx}]에 지원하지 않는 태그 <${badTag}>가 있습니다.`);
            }
          } else {
            const start = Number.isInteger(op.startIndex) ? op.startIndex : 0;
            const end = Number.isInteger(op.endIndex) ? op.endIndex : total - 1;
            if (start < 0 || end < start || end >= total) {
              newIssues.push(`HWP doc.replace_paragraphs: 범위 [${start}..${end}] 오류(0..${total})`);
            } else {
              for (let i = start; i <= end; i += 1) {
                if (byIndex.get(i)?.hasControls && !insertBelowAllowed) {
                  newIssues.push(`HWP 문단 [${i}] 개체 포함 문단은 범위 교체할 수 없습니다.`);
                  break;
                }
              }
            }
            const blocks = Array.isArray(op.blocks) ? op.blocks : [];
            for (const [bIdx, block] of blocks.entries()) {
              const issue = blockIssue(block, bIdx);
              if (issue) newIssues.push(issue);
            }
          }
        } else if (kind === "doc.append") {
          const blocks = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : [String(op.text ?? "")];
          for (const [bIdx, block] of blocks.entries()) {
            const issue = blockIssue(block, bIdx);
            if (issue) newIssues.push(issue);
          }
        } else if (kind === "doc.format_span") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP doc.format_span: 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const formatIssueText = formatIssue(op?.format, CHAR_KEYS, `HWP doc.format_span(index=${idx}) 글자 서식`);
          if (formatIssueText) { newIssues.push(formatIssueText); continue; }
          const hasSearch = op?.search !== undefined;
          const hasRange = op?.start !== undefined || op?.end !== undefined;
          if (hasSearch === hasRange) {
            newIssues.push(`HWP doc.format_span(index=${idx}): search 또는 start/end 하나만 지정해야 합니다.`);
            continue;
          }
          if (hasSearch) {
            const search = String(op.search ?? "");
            if (!search.trim()) { newIssues.push(`HWP doc.format_span(index=${idx}): search가 비어 있습니다.`); continue; }
            const entry = byIndex.get(idx);
            if (entry && typeof entry.text === "string" && !entry.text.includes(search)) {
              newIssues.push(`HWP doc.format_span(index=${idx}): search='${search.slice(0, 40)}'를 찾지 못했습니다.`);
            }
          } else {
            const start = Number(op?.start);
            const end = Number(op?.end);
            if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
              newIssues.push(`HWP doc.format_span(index=${idx}): start/end 범위가 올바르지 않습니다.`);
            }
          }
        } else if (kind === "doc.format_paragraph") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP doc.format_paragraph: 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const formatIssueText = formatIssue(op?.format, PARA_KEYS, `HWP doc.format_paragraph(index=${idx}) 문단 서식`);
          if (formatIssueText) newIssues.push(formatIssueText);
        } else if (kind === "doc.table") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP doc.table: 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const entry = byIndex.get(idx);
          const issue = docTableIssue(op, entry, idx);
          if (issue) newIssues.push(issue);
          if (String(op?.action || "") === "create") {
            const mpLint = lintHwpMultiPageTable({
              rowCount: Number(op?.rows) || (Array.isArray(op?.cells) ? op.cells.length : 0),
              inline: Boolean(op?.inline),
              treatAsChar: Boolean(op?.inline),
              repeatHeader: op?.headerRow !== false,
              pageBreak: op?.pageBreak || "Cell",
            });
            if (!mpLint.ok) newIssues.push(...mpLint.issues);
          }
          if (op?.format !== undefined) {
            const fmtIssue = formatIssue(op.format, CHAR_KEYS, `HWP doc.table(index=${idx}) 셀 글자 서식`);
            if (fmtIssue) newIssues.push(fmtIssue);
          }
          if (op?.paragraphFormat !== undefined) {
            const fmtIssue = formatIssue(op.paragraphFormat, PARA_KEYS, `HWP doc.table(index=${idx}) 셀 문단 서식`);
            if (fmtIssue) newIssues.push(fmtIssue);
          }
        } else if (kind === "doc.table_patch_rows") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP doc.table_patch_rows: 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const rows = Array.isArray(op?.rows) ? op.rows : [];
          if (rows.length === 0 || rows.length > 256) {
            newIssues.push(`HWP doc.table_patch_rows(index=${idx}): 행 수(${rows.length})가 허용 범위(1..256)를 벗어났습니다.`);
            continue;
          }
          let cells = 0;
          for (const row of rows) {
            if (!Array.isArray(row) || row.length === 0) {
              newIssues.push(`HWP doc.table_patch_rows(index=${idx}): 빈 행이 포함되었습니다.`);
              break;
            }
            cells += row.length;
            if (cells > 4096) {
              newIssues.push(`HWP doc.table_patch_rows(index=${idx}): 총 셀 수가 상한(4,096셀)을 초과했습니다.`);
              break;
            }
          }
          const targetTable = Array.isArray(byIndex.get(idx)?.tables)
            ? byIndex.get(idx).tables.find((t) => Number(t?.controlIndex ?? 0) === Number(op?.controlIndex ?? 0)) || byIndex.get(idx).tables[0]
            : null;
          const totalTableRows = Math.max(rows.length, Number(targetTable?.rowCount || 0));
          const mpPatchLint = lintHwpMultiPageTable({
            rowCount: totalTableRows,
            inline: targetTable?.treatAsChar === true || targetTable?.inline === true,
            treatAsChar: targetTable?.treatAsChar === true,
            repeatHeader: targetTable?.repeatHeader,
            pageBreak: targetTable?.pageBreak || (op?.preserveLayout === false ? "None" : "Cell"),
            preserveLayout: op?.preserveLayout,
          });
          if (!mpPatchLint.ok) {
            newIssues.push(...mpPatchLint.issues);
          }
        }
      }
      return { ok: newIssues.length === 0, issues: newIssues };
    }

    if (mod === "DOC") {
      const liveEditor = ctx.document?.getElementById?.("doc-editor");
      const clone = ctx.document.createElement("div");
      if (liveEditor?.dataset) {
        for (const [k, v] of Object.entries(liveEditor.dataset)) clone.dataset[k] = v;
      }
      const liveBlocks = liveEditor && ctx.docBlocksOf ? ctx.docBlocksOf(liveEditor) : [];
      if (ctx.forInsertBelow !== true) {
        const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
        const hasControls = docHtml?.blockHasControls
          || ((block) => {
            const tag = String(block?.tagName || "").toLowerCase();
            if (tag === "table") return false;
            return Boolean(block?.querySelector?.('img.doc-inline-image, figure.eo-doc-shape, figure.eo-doc-chart, figure[data-eo-ext-img-target], .eo-textbox, .eo-form-ctrl, .eo-math, [contenteditable="false"]'));
          });
        const checkBlock = (index, label) => {
          if (!Number.isInteger(index) || index < 0 || index >= liveBlocks.length) return;
          if (!hasControls(liveBlocks[index])) return;
          const issue = `${label} 문단 [${index}]에는 개체가 있어 제자리에서 바꿀 수 없습니다.`;
          if (!newIssues.includes(issue)) newIssues.push(issue);
        };
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          if (kind === "doc.replace_span") {
            checkBlock(Number(op?.index), "DOC doc.replace_span");
          } else if (kind === "doc.format_span") {
            checkBlock(Number(op?.index), "DOC doc.format_span");
          } else if (kind === "doc.replace_paragraphs") {
            if (Array.isArray(op.replacements)) {
              for (const rep of op.replacements) checkBlock(Number(rep?.index), "DOC doc.replace_paragraphs");
            } else {
              const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
              const end = Number.isInteger(op.endIndex) ? Math.min(liveBlocks.length - 1, op.endIndex) : liveBlocks.length - 1;
              for (let i = start; i <= end; i += 1) checkBlock(i, "DOC doc.replace_paragraphs");
            }
          }
        }
      }

      // Large-DOC O(touched + ±2 neighbors) slicing: avoid cloning entire 200p #doc-editor DOM twice per turn.
      let opsForClone = operations;
      let cacheScopeKey = "full";
      const totalLive = liveBlocks.length;
      if (totalLive > 16) {
        const indexSet = new Set();
        let canSlice = true;
        const addWindow = (idx) => {
          const lo = Math.max(0, idx - 2);
          const hi = Math.min(totalLive - 1, idx + 2);
          for (let i = lo; i <= hi; i += 1) indexSet.add(i);
        };
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          if (kind === "doc.replace_span" || kind === "doc.format_span" || kind === "doc.format_paragraph") {
            const idx = Number(op?.index);
            if (!Number.isInteger(idx) || idx < 0 || idx >= totalLive) {
              newIssues.push("대상을 찾을 수 없는 문단 인덱스입니다.");
              return { ok: false, issues: newIssues };
            }
            addWindow(idx);
          } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
            for (const rep of op.replacements) {
              const idx = Number(rep?.index);
              if (Number.isInteger(idx) && idx >= 0 && idx < totalLive) addWindow(idx);
            }
          } else if (kind === "doc.replace_paragraphs") {
            const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
            const end = Number.isInteger(op.endIndex) ? Math.min(totalLive - 1, op.endIndex) : totalLive - 1;
            if (end - start > 64) {
              canSlice = false;
              break;
            }
            const lo = Math.max(0, start - 2);
            const hi = Math.min(totalLive - 1, end + 2);
            for (let i = lo; i <= hi; i += 1) indexSet.add(i);
          } else if (kind === "doc.append") {
            if (totalLive > 0) addWindow(totalLive - 1);
          }
        }
        if (canSlice && indexSet.size > 0 && indexSet.size < totalLive) {
          const sortedIndices = Array.from(indexSet).sort((a, b) => a - b);
          const remap = new Map();
          sortedIndices.forEach((origIdx, localIdx) => {
            remap.set(origIdx, localIdx);
            const blk = liveBlocks[origIdx];
            if (typeof blk?.cloneNode === "function") clone.appendChild(blk.cloneNode(true));
          });
          cacheScopeKey = "slice:" + sortedIndices.join(",");
          opsForClone = operations.map((op) => {
            const kind = String(op?.op || op?.type || op?.kind || "").trim();
            if (kind === "doc.replace_span" || kind === "doc.format_span" || kind === "doc.format_paragraph") {
              return { ...op, index: remap.get(Number(op.index)) };
            }
            if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
              return {
                ...op,
                replacements: op.replacements.map((rep) => {
                  const idx = Number(rep?.index);
                  return remap.has(idx) ? { ...rep, index: remap.get(idx) } : rep;
                }),
              };
            }
            if (kind === "doc.replace_paragraphs") {
              const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
              const end = Number.isInteger(op.endIndex) ? Math.min(totalLive - 1, op.endIndex) : totalLive - 1;
              return {
                ...op,
                startIndex: remap.get(start) ?? 0,
                endIndex: remap.get(end) ?? (sortedIndices.length - 1),
              };
            }
            return op;
          });
        } else {
          for (const blk of liveBlocks) {
            if (typeof blk.cloneNode === "function") clone.appendChild(blk.cloneNode(true));
          }
        }
      } else {
        for (const blk of liveBlocks) {
          if (typeof blk.cloneNode === "function") clone.appendChild(blk.cloneNode(true));
        }
      }
      try {
        const isPagesFlavor = liveEditor?.dataset?.eoDocFlavor === "pages" || ctx.isPagesFlavor === true;
        const docCache = lintCacheFor(ctx, ctx.document);
        const cloneDigest = typeof clone.innerHTML === "string"
          ? clone.innerHTML
          : Array.from(clone.children || []).map((c) => `${c.tagName}:${c.textContent || ""}`).join("\u0000");
        const docBaseKey = `${cacheScopeKey}|${cloneDigest}`;
        let baseIssues = cachedLintBaseline(docCache, "DOC", docBaseKey, lintApi);
        if (!baseIssues) {
          baseIssues = storeLintBaseline(docCache, "DOC", docBaseKey, lintApi, await collectDocContainerLintIssues(clone, ctx, lintApi));
        }
        applyDocOpsToClone(clone, opsForClone, ctx);
        const afterIssues = await collectDocContainerLintIssues(clone, ctx, lintApi);
        newIssues.push(...diffNewLintIssues(baseIssues, afterIssues));
        if (isPagesFlavor) {
          for (const op of operations) {
            const kind = String(op?.op || op?.type || op?.kind || "").trim();
            if (Object.hasOwn(PAGES_LOSS_LABEL_MAP, kind)) {
              newIssues.push(`.pages 문서에서는 '${PAGES_LOSS_LABEL_MAP[kind]}'(${kind}) 저장 시 손실이 발생합니다.`);
            }
          }
        }
      } catch (err) {
        newIssues.push(String(err?.message || err));
      }
      return { ok: newIssues.length === 0, issues: newIssues };
    }

    if (mod === "BASE") {
      const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBaseStudio?.();
      const state = studio?.getState?.();
      const table = state?.tables?.find((t) => t.id === state.activeTableId) || state?.tables?.[0] || null;
      for (const op of operations) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "base.add_field") {
          const name = String(op.name || "").trim();
          if (!name) newIssues.push("base.add_field: 필드 이름이 비어 있습니다.");
          else if (table?.fields?.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
            newIssues.push(`base.add_field: 이미 존재하는 필드 '${name}'입니다.`);
          }
        } else if (kind === "base.update_records") {
          const updates = Array.isArray(op.updates) ? op.updates : [];
          if (updates.length === 0) newIssues.push("base.update_records: 수정할 항목이 비어 있습니다.");
          const recCount = table?.records?.length ?? Infinity;
          for (const u of updates) {
            const idx = Number(u?.rowIndex);
            if (!Number.isInteger(idx) || idx < 0 || idx >= recCount) {
              newIssues.push(`base.update_records: 행 인덱스 ${u?.rowIndex}가 범위를 벗어났습니다.`);
            }
          }
        } else if (kind === "base.delete_records") {
          const indices = Array.isArray(op.rowIndices) ? op.rowIndices : [];
          if (indices.length === 0 || indices.length > 1000) {
            newIssues.push("base.delete_records: 삭제 행 수는 1~1,000건이어야 합니다.");
          }
          const recCount = table?.records?.length ?? Infinity;
          for (const rawIdx of indices) {
            const idx = Number(rawIdx);
            if (!Number.isInteger(idx) || idx < 0 || idx >= recCount) {
              newIssues.push(`base.delete_records: 행 인덱스 ${rawIdx}가 테이블 범위를 벗어났습니다.`);
            }
          }
        }
      }
      return { ok: newIssues.length === 0, issues: newIssues };
    }

    if (mod === "BOARD") {
      const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.();
      const state = studio?.getState?.();
      const existingIds = new Set((state?.nodes || []).map((n) => String(n.id || "")));
      for (const op of operations) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "board.add_graph") {
          const nodes = Array.isArray(op.nodes) ? op.nodes : [];
          const edges = Array.isArray(op.edges) ? op.edges : [];
          if (nodes.length === 0) newIssues.push("board.add_graph: 노드가 비어 있습니다.");
          const addedIds = new Set(nodes.map((n, i) => String(n?.id || `g-${i + 1}`).trim()));
          for (const e of edges) {
            const from = String(e?.from || "").trim();
            const to = String(e?.to || "").trim();
            if (!from || !to || from === to || (!addedIds.has(from) && !existingIds.has(from)) || (!addedIds.has(to) && !existingIds.has(to))) {
              newIssues.push(`board.add_graph: 유효하지 않은 연결선 참조(${from} -> ${to})입니다.`);
            }
          }
        } else if (kind === "board.update_node" || kind === "board.delete_node") {
          const nodeId = String(op.nodeId || "").trim();
          if (!nodeId || (state && !existingIds.has(nodeId))) {
            newIssues.push(`${kind}: 대상 노드 '${nodeId}'를 찾을 수 없습니다.`);
          }
        }
      }
      return { ok: newIssues.length === 0, issues: newIssues };
    }

    if (mod === "PDF") {
      for (const op of operations) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "pdf.rotate") {
          const deg = Number(op.degrees);
          if (!Number.isInteger(deg) || deg === 0 || deg % 90 !== 0 || Math.abs(deg) > 360) {
            newIssues.push(`pdf.rotate: 회전 각도(${op.degrees})는 0이 아닌 90의 배수여야 합니다.`);
          }
        } else if (kind === "pdf.markup" || kind === "pdf.stamp" || kind === "pdf.watermark") {
          if (typeof op.text !== "string") {
            newIssues.push(`${kind}: text는 문자열이어야 합니다.`);
          } else if (/[\u0000-\u001F\u007F-\u009F]/.test(op.text)) {
            newIssues.push(`${kind}: 제어 문자는 허용되지 않습니다.`);
          }
        }
      }
      return { ok: newIssues.length === 0, issues: newIssues };
    }

    const sheetOps = ctx.sheetOps;
    if (mod === "SHEET" && sheetOps?.collectSheetFormulaErrors) {
      const sc = ctx.getSheetController?.();
      const activeName = ctx.getActiveSheetName();
      const liveMap = sc?.snapshotDomSheetCells ? sc.snapshotDomSheetCells() : (ctx.sheetDataStore[activeName] || {});

      // Pre-check sheet tab ops & accidental formula-to-literal overwrites (P1-3).
      const formulaOverwrites = [];
      for (const op of operations) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "sheet.add_sheet") {
          const nm = String(op.name || "").trim();
          if (!nm || /[:\\/?*\[\]]/.test(nm) || nm.length > 31) newIssues.push(`sheet.add_sheet: 유효하지 않은 시트 이름 '${nm}'입니다.`);
          else if (Object.keys(ctx.sheetDataStore || {}).some((k) => k.toLowerCase() === nm.toLowerCase())) {
            newIssues.push(`sheet.add_sheet: 이미 존재하는 시트 '${nm}'입니다.`);
          }
        } else if (kind === "sheet.delete_sheet") {
          const sh = String(op.sheet || "").trim();
          if (!Object.hasOwn(ctx.sheetDataStore || {}, sh)) newIssues.push(`sheet.delete_sheet: 시트 '${sh}'를 찾을 수 없습니다.`);
          else if (Object.keys(ctx.sheetDataStore || {}).length <= 1) newIssues.push("sheet.delete_sheet: 마지막 시트는 삭제할 수 없습니다.");
        } else if (kind === "sheet.rename_sheet") {
          const sh = String(op.sheet || "").trim();
          const dst = String(op.newName || "").trim();
          if (!Object.hasOwn(ctx.sheetDataStore || {}, sh)) newIssues.push(`sheet.rename_sheet: 시트 '${sh}'를 찾을 수 없습니다.`);
          if (!dst || /[:\\/?*\[\]]/.test(dst) || dst.length > 31) newIssues.push(`sheet.rename_sheet: 유효하지 않은 새 이름 '${dst}'입니다.`);
        } else if (kind === "sheet.write" && Array.isArray(op.cells)) {
          const sh = String(op.sheet || activeName);
          const store = sh === activeName ? liveMap : (ctx.sheetDataStore?.[sh] || {});
          for (const c of op.cells) {
            const coord = String(c?.coord || "").trim().toUpperCase();
            if (!coord) continue;
            const prev = store[coord];
            const nextRaw = String(c?.raw ?? c?.formula ?? c?.value ?? "");
            if (prev && typeof prev.formula === "string" && prev.formula.startsWith("=") && !nextRaw.startsWith("=")) {
              formulaOverwrites.push(`${sh}!${coord}`);
            }
          }
        }
      }
      if (formulaOverwrites.length > 0 && ctx.allowFormulaToLiteral !== true) {
        newIssues.push(`기존 수식 셀(${formulaOverwrites.slice(0, 6).join(", ")})을 상수 값으로 덮어쓰려 합니다. 수식을 유지하거나 명시적으로 요청된 경우에만 값으로 바꾸십시오.`);
      }
      if (newIssues.length > 0) {
        return { ok: false, issues: newIssues, formulaOverwrites };
      }

      const needsEval = operations.some((op) => {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "sheet.structure" && op?.action !== "freeze" && op?.action !== "unfreeze") return true;
        if (kind === "sheet.table" && (op?.action === "total_row" || ((op?.action || "create") === "create" && op?.totalRow === true))) return true;
        if (kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column" || kind === "sheet.unmerge_fill" || kind === "sheet.merge_by_schema") return true;
        if (kind === "sheet.write" && Array.isArray(op.cells)) {
          return op.cells.some((c) => String(c?.raw ?? c?.formula ?? "").startsWith("="));
        }
        return false;
      });
      if (!needsEval) return { ok: true, issues: [] };
      const sessionStore = sc?.store || ctx.sheetStoreHelpers || null;

      // Wave 1 Rust sheet session `dryRun`: validates 100k+ cells in Rust DAG without cloning `sheetDataStore`.
      if (typeof sessionStore?.runDryRun === "function") {
        const directChanges = [];
        const structures = [];
        const vectorOps = [];
        let canUseSessionDryRun = true;
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          const sh = String(op?.sheet || activeName);
          if (kind === "sheet.write") {
            for (const c of Array.isArray(op.cells) ? op.cells : []) {
              const coord = String(c?.coord || "").trim().toUpperCase();
              if (!coord) continue;
              directChanges.push({ sheet: sh, cell: coord, value: String(c?.raw ?? c?.formula ?? c?.value ?? "") });
            }
          } else if (kind === "sheet.structure" && op?.action !== "freeze" && op?.action !== "unfreeze") {
            const act = String(op.action || "");
            const isRow = act === "insert_rows" || act === "delete_rows";
            const isInsert = act === "insert_rows" || act === "insert_cols";
            structures.push({
              sheet: sh,
              axis: isRow ? "row" : "col",
              op: isInsert ? "insert" : "delete",
              at: Math.max(1, Number(op.at ?? op.index) || 1),
              count: Math.max(1, Math.min(64, Number(op.count) || 1)),
            });
          } else if (kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column" || kind === "sheet.unmerge_fill" || kind === "sheet.merge_by_schema") {
            vectorOps.push({ ...op, kind, sheet: sh });
          } else if (kind === "sheet.table") {
            canUseSessionDryRun = false;
            break;
          }
        }
        if (canUseSessionDryRun && (directChanges.length > 0 || structures.length > 0 || vectorOps.length > 0)) {
          const liveMap = sc?.snapshotDomSheetCells ? sc.snapshotDomSheetCells() : (ctx.sheetDataStore[activeName] || {});
          const dryPayload = {
            ...(directChanges.length > 0 ? { changes: directChanges } : {}),
            ...(structures.length > 0 ? { structures } : {}),
            ...(vectorOps.length > 0 ? { vectorOps } : {}),
          };
          const dryRes = await sessionStore.runDryRun({ ...ctx.sheetDataStore, [activeName]: liveMap }, dryPayload);
          if (dryRes?.ok && dryRes.answer) {
            const ans = dryRes.answer;
            for (const errItem of Array.isArray(ans.errorSamples) ? ans.errorSamples : []) {
              if (!errItem?.cell || !errItem?.error) continue;
              newIssues.push(`${errItem.sheet || activeName}!${errItem.cell} 셀 수식 오류 ${errItem.error}`);
            }
            if (ans.timedOut === true) {
              newIssues.push("시트 사전 계산 시간 상한을 초과했습니다.");
            }
            const coercionWarnings = Array.isArray(ans.coercionWarnings) ? ans.coercionWarnings : [];
            return {
              ok: newIssues.length === 0,
              issues: newIssues,
              ...(coercionWarnings.length > 0 ? { coercionWarnings } : {}),
              dryRunReport: ans,
            };
          }
        }
      }

      if (typeof ctx.invokeIpc !== "function") return { ok: true, issues: [] };
      const candidateStore = JSON.parse(JSON.stringify({ ...ctx.sheetDataStore, [activeName]: liveMap }));
      const candidateRows = { ...ctx.sheetRowCounts };
      const baselineErrs = new Set(sheetOps.collectSheetFormulaErrors(candidateStore).map((e) => e.key));
      try {
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          const sheetName = String(op.sheet || activeName);
          if (!Object.hasOwn(candidateStore, sheetName)) {
            if (sheetName !== activeName) throw new Error("없는 시트입니다: " + sheetName);
            candidateStore[sheetName] = Object.create(null);
          }
          if (kind === "sheet.write") {
            for (const c of Array.isArray(op.cells) ? op.cells : []) {
              const coord = String(c?.coord || "").trim().toUpperCase();
              if (!coord) continue;
              const rawStr = String(c.raw ?? c.formula ?? c.value ?? "");
              const isF = rawStr.startsWith("=");
              candidateStore[sheetName][coord] = { value: isF ? "" : rawStr, formula: isF ? rawStr : "" };
            }
          } else if (kind === "sheet.structure" || kind === "sheet.table") {
            sheetOps.executeExtendedSheetOp(kind, op, {
              sheetName,
              sheetDataStore: candidateStore,
              sheetRowCounts: candidateRows,
              locations: [],
            }, { dryRun: true });
          } else if (sheetOps.VECTOR_SHEET_KINDS?.has(kind)) {
            await sheetOps.executeVectorSheetOp(kind, op, {
              sheetName,
              sheetDataStore: candidateStore,
              sheetRowCounts: candidateRows,
              locations: [],
            }, { dryRun: false });
          }
        }
        const cells = [];
        const targets = [];
        const normNum = host.__CONSORSOFFICE_SHEET_UTILS__?.normalizeFormattedNumericCell || ((v) => String(v ?? ""));
        for (const shName of Object.keys(candidateStore)) {
          const snap = candidateStore[shName] || {};
          for (const ref of Object.keys(snap)) {
            const entry = snap[ref];
            if (!entry) continue;
            const f = String(entry.formula || "");
            if (f.startsWith("=")) targets.push({ sheet: shName, cell: ref });
            if (f || entry.value) {
              const val = f ? f : entry.t === "s" ? String(entry.value) : normNum(entry.value);
              cells.push({ sheet: shName, cell: ref, value: val });
            }
          }
        }
        if (targets.length > 0 && cells.length <= MAX_DRY_RUN_EVAL_CELLS) {
          let rpcRes = null;
          try {
            rpcRes = await ctx.invokeIpc("evaluate_sheet", JSON.stringify({
              sheet: activeName,
              sheets: Object.keys(candidateStore),
              targets,
              cells,
            }));
          } catch {
            rpcRes = null;
          }
          if (rpcRes) {
            const tVals = Array.isArray(rpcRes?.targetValues) ? rpcRes.targetValues : null;
            const bVals = rpcRes?.values && typeof rpcRes.values === "object" ? rpcRes.values : null;
            targets.forEach((t, idx) => {
              const outVal = tVals && idx < tVals.length
                ? tVals[idx]
                : bVals ? (bVals[t.sheet + "!" + t.cell] ?? bVals[t.sheet.toUpperCase() + "!" + t.cell.toUpperCase()])
                  : (targets.length === 1 ? rpcRes?.value : undefined);
              if (outVal !== undefined && candidateStore[t.sheet]?.[t.cell]) {
                candidateStore[t.sheet][t.cell].value = String(outVal);
              }
            });
          }
        }
        for (const e of sheetOps.collectSheetFormulaErrors(candidateStore)) {
          if (!baselineErrs.has(e.key)) {
            newIssues.push(`${e.sheet}!${e.coord} 셀 수식 오류 ${e.error} (${e.formula})`);
          }
        }
      } catch (err) {
        newIssues.push(String(err?.message || err));
      }
    }
    return { ok: newIssues.length === 0, issues: newIssues };
  }

  function createCopilotAgentLoop(deps) {
    const {
      invokeIpc,
      canStreamIpc,
      streamApi,
      copilotActions,
      mcpClient,
    } = deps;
    const { clipCodePoints, clipUtf8Bytes } = host.__CONSORSOFFICE_COPILOT_TEXT__;

    function formatToolArgsSummary(tc) {
      if (!tc || typeof tc !== "object") return "";
      return Object.entries(tc)
        .filter(([k, v]) => k !== "name" && k !== "id" && v !== undefined && v !== null && v !== "")
        .slice(0, 4)
        .map(([k, v]) => {
          let text;
          if (typeof v === "string") text = v;
          else if (v && typeof v === "object") {
            try {
              text = JSON.stringify(v);
            } catch {
              text = String(v);
            }
          } else text = String(v);
          return `${k}=${clipCodePoints(text, 48)}`;
        })
        .join(",");
    }

    function isMcpClientCall(tc) {
      return typeof tc?.name === "string" && tc.name.startsWith("mcp__");
    }

    function formatDenseToolResult(name, result) {
      if (!result || typeof result !== "object") return String(result ?? "");
      if (typeof result.tsv === "string" && result.tsv) return result.tsv;
      if (Array.isArray(result.lines)) {
        const hdr = Number.isInteger(result.totalParagraphs)
          ? `[문단 전체 ${result.totalParagraphs}개]`
          : Number.isInteger(result.totalSlides)
            ? `[슬라이드 전체 ${result.totalSlides}장]`
            : result.query ? `[검색: ${result.query}${result.truncated ? ", 일부 생략" : ""}]` : "";
        return [hdr, ...result.lines].filter(Boolean).join("\n");
      }
      if (Array.isArray(result.blocks)) {
        const hdr = Number.isInteger(result.totalParagraphs) ? `[문단 전체 ${result.totalParagraphs}개]` : "";
        const ls = result.blocks.map((b) => `  [${b.index}] ${String(b.text ?? "").replace(/[\r\n]+/g, " ")}`);
        return [hdr, ...ls].filter(Boolean).join("\n");
      }
      if (Array.isArray(result.matches)) {
        return result.matches.map((m) => (m.page ? `[${m.page}쪽] ${m.snippet || ""}` : `${m.sheet || ""}!${m.coord || ""}: ${m.raw ?? m.value ?? ""}`)).join("\n");
      }
      return JSON.stringify(result);
    }

    function mcpServerKey(toolName) {
      const m = /^mcp__([^_]+)__/.exec(String(toolName || ""));
      return m ? m[1] : "mcp";
    }

    function buildReadToolTelemetry(mod, tc) {
      const name = String(tc?.name || "");
      const describeToolCall = host.__CONSORSOFFICE_COPILOT_STEP_LABELS__?.describeToolCall;
      const phaseLabel = typeof describeToolCall === "function" ? describeToolCall(tc) : name;
      const ev = {
        kind: "telemetry",
        source: "read_tool",
        tool: name,
        module: mod,
        phaseLabel,
        cursorTarget: "",
        affectedBounds: "",
      };
      if (name === "read_doc_blocks") {
        const startIndex = Math.max(0, Number(tc.startIndex) || 0);
        const endIndex = Number.isInteger(Number(tc.endIndex)) ? Math.max(startIndex, Number(tc.endIndex)) : startIndex;
        ev.paragraphIndex = startIndex;
        ev.startIndex = startIndex;
        ev.endIndex = endIndex;
        ev.cursorTarget = endIndex > startIndex ? `문단 ${startIndex + 1}~${endIndex + 1}` : `문단 ${startIndex + 1}`;
      } else if (name === "read_sheet_range" || name === "read_sheet_cells" || name === "find_sheet_cells" || name === "trace_sheet_precedents" || name === "detect_sheet_anomalies") {
        const sheet = typeof tc.sheet === "string" ? tc.sheet : "";
        const range = typeof tc.range === "string" ? tc.range : (typeof tc.cell === "string" ? tc.cell : "");
        ev.sheet = sheet;
        ev.range = range;
        ev.affectedBounds = range;
        ev.cursorTarget = range ? (sheet ? `${sheet}!${range}` : range) : String(tc.query || sheet || "");
      } else if (name === "read_hwp_outline" || name === "read_hwp_table_rows" || name === "read_hwp_fields" || name === "read_table_rows" || name.startsWith("read_hwp_")) {
        const idx = Number(tc.index ?? tc.paragraphIndex ?? 0);
        ev.paragraphIndex = Number.isInteger(idx) && idx >= 0 ? idx : 0;
        ev.cursorTarget = name === "read_hwp_outline"
          ? "HWP 문서 개요"
          : (name === "read_hwp_fields" ? "HWP 양식 필드" : `문단 ${ev.paragraphIndex + 1}`);
      } else if (name === "verify_doc_numbers") {
        const startIndex = Math.max(0, Number(tc.startIndex) || 0);
        ev.paragraphIndex = startIndex;
        ev.startIndex = startIndex;
        ev.cursorTarget = Number.isInteger(Number(tc.tableIndex))
          ? `표 ${Number(tc.tableIndex) + 1} 수치 검증`
          : "본문·표 수치 교차검증";
      } else if (name === "read_slides") {
        const start = Math.max(0, Number(tc.start) || 0);
        ev.slideIndex = start;
        ev.cursorTarget = `슬라이드 ${start + 1}`;
      } else if (name === "search_pdf_pages") {
        ev.cursorTarget = String(tc.query || "");
      }
      return ev;
    }

    async function runSingleToolCall(mod, tc, compactor, onTelemetry) {
      const name = String(tc?.name || "");
      const argStr = formatToolArgsSummary(tc);
      const source = isMcpClientCall(tc) ? "mcp" : "local";
      const id = typeof tc?.id === "string" && tc.id ? tc.id : undefined;
      if (source === "local" && typeof onTelemetry === "function") {
        onTelemetry(buildReadToolTelemetry(mod, tc));
      }
      try {
        if (source === "mcp") {
          if (typeof mcpClient?.callTool !== "function") {
            throw new Error("로컬 MCP 클라이언트를 사용할 수 없습니다.");
          }
          const result = await mcpClient.callTool(name, tc.arguments || {});
          const rawText = String(result?.text ?? "");
          const header = `[${name}(${argStr})${result?.isError ? " 도구 오류" : ""}]`;
          const body = `${header}\n${rawText}`;
          return {
            id,
            name,
            source,
            rawResult: result,
            body,
            isError: Boolean(result?.isError),
            truncated: false,
            xmlChunk: wrapToolResultXml(name, source, body),
          };
        }
        if (compactor) {
          const entry = await compactor.runCachedReadTool(mod, tc, copilotActions.executeReadTool);
          if (entry.cached) {
            const body = `[${name}(${argStr})] ${entry.receipt}`;
            return {
              id,
              name,
              source,
              rawResult: null,
              body,
              isError: false,
              truncated: false,
              xmlChunk: wrapToolResultXml(name, source, body),
            };
          }
          const dense = formatDenseToolResult(name, entry.result);
          const body = `[${name}(${argStr}) sha256=${entry.sha256.slice(0, 12)}]\n${dense}`;
          return {
            id,
            name,
            source,
            rawResult: entry.result,
            body,
            isError: false,
            truncated: Boolean(entry.result?.truncated),
            xmlChunk: wrapToolResultXml(name, source, body),
          };
        }
        const result = await copilotActions.executeReadTool(mod, name, tc);
        const body = `[${name}(${argStr})]\n${formatDenseToolResult(name, result)}`;
        return {
          id,
          name,
          source,
          rawResult: result,
          body,
          isError: false,
          truncated: Boolean(result?.truncated),
          xmlChunk: wrapToolResultXml(name, source, body),
        };
      } catch (err) {
        const body = `[${name}(${argStr}) 오류] ${String(err?.message || err)}`;
        return {
          id,
          name,
          source,
          rawResult: null,
          body,
          isError: true,
          truncated: false,
          xmlChunk: wrapToolResultXml(name, source, body),
        };
      }
    }

    async function executeToolCalls(mod, toolCalls, compactor, turnOrdinal = 0, onTelemetry = null, onPlanStep = null) {
      const describeToolCall = host.__CONSORSOFFICE_COPILOT_STEP_LABELS__?.describeToolCall || (() => "문서 내용 확인");
      const valid = [];
      for (let i = 0; i < toolCalls.length; i += 1) {
        const tc = toolCalls[i];
        if (tc && typeof tc === "object") {
          const callId = typeof tc.id === "string" && tc.id.trim()
            ? tc.id.trim()
            : `call_turn_${turnOrdinal}_${i}`;
          const stepId = `step_${turnOrdinal}_${i}`;
          const label = describeToolCall(tc);
          valid.push({ idx: i, tc, callId, stepId, label });
          onPlanStep?.({ stepId, label, status: i === 0 ? "active" : "pending" });
        }
      }
      const ordered = new Array(valid.length);
      const localItems = [];
      const mcpByServer = new Map();
      for (let slot = 0; slot < valid.length; slot += 1) {
        const { tc, stepId, label } = valid[slot];
        if (isMcpClientCall(tc)) {
          const sk = mcpServerKey(tc.name);
          if (!mcpByServer.has(sk)) mcpByServer.set(sk, []);
          mcpByServer.get(sk).push({ slot, tc, stepId, label });
        } else {
          localItems.push({ slot, tc, stepId, label });
        }
      }

      // Run independent read-only local calls with bounded parallelism (MAX_PARALLEL_READS),
      // and serialize per-MCP-server queues concurrently across distinct servers.
      const workers = [];
      let localCursor = 0;
      const localWorkerCount = Math.min(MAX_PARALLEL_READS, localItems.length);
      for (let w = 0; w < localWorkerCount; w += 1) {
        workers.push((async () => {
          while (localCursor < localItems.length) {
            const item = localItems[localCursor];
            localCursor += 1;
            onPlanStep?.({ stepId: item.stepId, label: item.label, status: "active" });
            ordered[item.slot] = await runSingleToolCall(mod, item.tc, compactor, onTelemetry);
            onPlanStep?.({ stepId: item.stepId, label: item.label, status: "done" });
          }
        })());
      }
      for (const serverQueue of mcpByServer.values()) {
        workers.push((async () => {
          for (const item of serverQueue) {
            onPlanStep?.({ stepId: item.stepId, label: item.label, status: "active" });
            ordered[item.slot] = await runSingleToolCall(mod, item.tc, compactor, onTelemetry);
            onPlanStep?.({ stepId: item.stepId, label: item.label, status: "done" });
          }
        })());
      }
      await Promise.allSettled(workers);

      const compactApi = host.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;
      const perToolBudget = Math.max(2048, Math.floor(MAX_TOOL_OUTPUT_BYTES / Math.max(1, ordered.length)));
      const chunks = [];
      const toolResults = [];
      for (let i = 0; i < ordered.length; i += 1) {
        const item = ordered[i];
        if (!item) continue;
        let finalBody = item.body;
        let wasTruncated = item.truncated;
        const bodyBytes = utf8ByteLength(finalBody);
        if (bodyBytes > perToolBudget || finalBody.length > MAX_TOOL_OUTPUT_CHARS) {
          wasTruncated = true;
          const clipped = typeof compactApi?.truncateMiddleUtf8 === "function"
            ? compactApi.truncateMiddleUtf8(finalBody, perToolBudget)
            : clipCodePoints(finalBody, MAX_TOOL_OUTPUT_CHARS);
          const hint = typeof compactApi?.formatTruncationHint === "function"
            ? `\n${compactApi.formatTruncationHint(item.name, valid[i].tc, item.rawResult)}`
            : "";
          finalBody = clipped + hint;
        }
        const wrapped = wrapToolResultXml(item.name, item.source, finalBody);
        const alignedId = item.id || valid[i].callId;
        chunks.push(wrapped);
        toolResults.push({
          id: alignedId,
          toolCallId: alignedId,
          name: item.name,
          source: item.source,
          output: sanitizeToolResultPayload(finalBody),
          isError: Boolean(item.isError),
          ...(wasTruncated ? { truncated: true } : {}),
        });
      }

      let combined = chunks.join("\n\n");
      if (utf8ByteLength(combined) > MAX_TOOL_OUTPUT_BYTES + 2048) {
        const capped = typeof compactApi?.truncateMiddleUtf8 === "function"
          ? compactApi.truncateMiddleUtf8(combined, MAX_TOOL_OUTPUT_BYTES)
          : clipCodePoints(combined, MAX_TOOL_OUTPUT_CHARS);
        combined = typeof clipUtf8Bytes === "function" ? clipUtf8Bytes(capped, MAX_TOOL_OUTPUT_BYTES) : capped;
      }
      return {
        text: combined,
        toolCalls: valid.map((v) => ({ ...v.tc, id: v.callId })),
        toolResults,
        rawResults: ordered,
      };
    }

    async function runOverflowCompaction(baseReq, priorHistory, loopSteps, compactApi, newSubRequestId, onToolStep, onActiveRequestId) {
      let nextHistory = [];
      let compactUsage = null;
      if (Array.isArray(priorHistory) && priorHistory.length > 0) {
        const prevSummary = compactApi.extractPreviousSummary(priorHistory);
        const startIdx = prevSummary ? 1 : 0;
        const bodyHistory = priorHistory.slice(startIdx);
        const keepRecent = bodyHistory.length > 2 ? bodyHistory.slice(-2) : [];
        const toSummarize = bodyHistory.length > 2 ? bodyHistory.slice(0, -2) : bodyHistory;
        let summaryText = "";
        if (toSummarize.length > 0 && typeof invokeIpc === "function" && baseReq?.provider) {
          try {
            const compactReqId = newSubRequestId ? newSubRequestId(90) : undefined;
            if (compactReqId) onActiveRequestId?.(compactReqId);
            const compactRes = await invokeIpc(
              "run_smart_assistant",
              JSON.stringify({
                action: "copilot_compact_summary",
                requestId: compactReqId,
                provider: baseReq.provider,
                history: toSummarize,
                previousSummary: prevSummary || undefined,
              }),
            );
            if (compactRes?.usage && typeof compactRes.usage === "object") {
              compactUsage = compactRes.usage;
            }
            if (typeof compactRes?.summary === "string" && compactRes.summary.trim()) {
              summaryText = compactRes.summary.trim();
            }
          } catch {
            // 요약 전용 IPC가 실패하면 결정적 로컬 체크포인트로 폴백한다.
          }
        }
        if (!summaryText) {
          summaryText = compactApi.buildDeterministicFallbackSummary(toSummarize, prevSummary);
        }
        nextHistory = [
          { role: "user", text: compactApi.wrapCompactionSummary(summaryText) },
          ...keepRecent,
        ];
      }
      if (Array.isArray(loopSteps) && loopSteps.length > 0) {
        if (loopSteps.length > 2) {
          let cut = loopSteps.length - 2;
          const isToolResultsStep = (s) => s?.role === "user" && Array.isArray(s.toolResults) && s.toolResults.length > 0;
          const isToolCallsStep = (s) => s?.role === "assistant" && Array.isArray(s.toolCalls) && s.toolCalls.length > 0;
          if (isToolResultsStep(loopSteps[cut])) {
            if (cut > 0 && isToolCallsStep(loopSteps[cut - 1])) {
              cut -= 1;
            } else {
              cut += 1;
            }
          }
          const tailSlice = loopSteps.slice(cut);
          loopSteps.length = 0;
          loopSteps.push(...tailSlice);
        }
        if (typeof compactApi.truncateMiddleUtf8 === "function") {
          for (const step of loopSteps) {
            if (step && typeof step.text === "string" && utf8ByteLength(step.text) > 2048) {
              step.text = compactApi.truncateMiddleUtf8(step.text, 2048);
            }
          }
        }
      }
      onToolStep?.("대화 문맥 자동 압축");
      return { history: nextHistory, usage: compactUsage };
    }

    async function runAgentTurn(params) {
      const {
        baseReq,
        newSubRequestId,
        isCancelled,
        onStreamText,
        onTelemetry,
        onActiveRequestId,
        onToolStep,
        onPlanStep,
        onPresenceState,
        onTickerUpdate,
        onUsageUpdate,
        prepareStep,
        taintTracker: injectedTaintTracker,
        planModeCtrl,
        consumeSteeringMessage,
        crossTurnToolCounts,
      } = params;

      const streaming = Boolean(canStreamIpc?.());
      const compactApi = host.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;
      const stuckApi = host.__CONSORSOFFICE_COPILOT_STUCK_DETECTOR__;
      const taintApi = host.__CONSORSOFFICE_COPILOT_TAINT_GUARD__;
      const taintTracker = injectedTaintTracker || taintApi?.createTaintTracker?.(baseReq.sessionTaint || {}) || null;
      if (taintTracker && Array.isArray(baseReq.mentions) && baseReq.mentions.length > 0) {
        taintTracker.observeMentions(baseReq.mentions);
      }
      const usageLimits = normalizeUsageLimits(params.usageLimits || baseReq.usageLimits);
      const detector = stuckApi?.createStuckDetector?.({ crossTurnToolCounts: crossTurnToolCounts || null }) || null;
      const toolRegistry = copilotActions.getToolRegistry?.()
        || host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__?.createDefaultToolRegistry?.()
        || null;
      let lastReview = null;
      let reviewBlocked = false;
      let stuckVerdict = null;
      let usageLimitExceeded = null;
      let totalToolCallsExecuted = 0;
      onPresenceState?.("reading");
      let priorHistory = compactApi
        ? compactApi.compactHistory(baseReq.history, MAX_HISTORY_SEND, undefined, undefined, { pinInitialGoal: true })
        : (Array.isArray(baseReq.history) ? baseReq.history.slice(-MAX_HISTORY_SEND) : []).map((h) => ({
          role: h?.role === "assistant" ? "assistant" : "user",
          text: typeof clipUtf8Bytes === "function"
            ? clipUtf8Bytes(String(h?.text ?? h?.content ?? ""), 16384)
            : String(h?.text ?? h?.content ?? ""),
        }));
      const loopSteps = [];
      const compactor = compactApi ? compactApi.createLoopCompactor() : null;
      const completedStepLabels = [];
      let cumulativeBytes = 0;
      let totalDropped = 0;
      let dropRetries = 0;
      let lintRetries = 0;
      let emptyRetries = 0;
      let repairRetries = 0;
      let stepTurns = 0;
      let totalCalls = 0;
      let didOverflowCompact = false;
      let didFinalSynthesis = false;
      let finalRes = null;
      let hasUsage = false;
      let hasCost = false;
      const totalUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        costNanoUsd: 0,
      };

      const recordUsage = (u) => {
        if (!u || typeof u !== "object") return;
        hasUsage = true;
        totalUsage.inputTokens += Number(u.inputTokens) || 0;
        totalUsage.outputTokens += Number(u.outputTokens) || 0;
        totalUsage.cachedTokens += Number(u.cachedTokens) || 0;
        totalUsage.cacheWriteTokens += Number(u.cacheWriteTokens) || 0;
        totalUsage.reasoningTokens += Number(u.reasoningTokens) || 0;
        const nano = Number(u.costNanoUsd);
        if (Number.isFinite(nano) && nano >= 0 && u.costNanoUsd !== undefined && u.costNanoUsd !== null) {
          totalUsage.costNanoUsd += nano;
          hasCost = true;
        }
      };

      const buildPartialProgressReply = (reasonText, pendingCalls = []) => {
        const parts = [];
        if (reasonText) parts.push(reasonText);
        if (completedStepLabels.length > 0) {
          parts.push(`완료된 조회: ${completedStepLabels.slice(-4).join(", ")}`);
        }
        if (Array.isArray(pendingCalls) && pendingCalls.length > 0) {
          const names = pendingCalls.map((tc) => String(tc?.name || "")).filter(Boolean).slice(0, 3);
          if (names.length > 0) parts.push(`남은 조회: ${names.join(", ")}`);
        }
        return parts.join(" · ") || "단계 한도에 도달해 작업을 마쳤습니다.";
      };

      while (stepTurns < MAX_TURNS && totalCalls < MAX_TOTAL_LLM_CALLS) {
        if (isCancelled()) return null;

        // Hard UsageLimits pre-request circuit breaker (R2-P1-7).
        const limitHit = checkUsageLimitsExceeded(
          { requests: totalCalls, toolCalls: totalToolCallsExecuted },
          totalUsage,
          usageLimits,
        );
        if (limitHit) {
          usageLimitExceeded = limitHit;
          if (!finalRes) {
            finalRes = {
              status: "ok",
              mode: baseReq.mode,
              reply: buildPartialProgressReply(limitHit.message),
              operations: [],
              toolCalls: [],
            };
          } else {
            finalRes = {
              ...finalRes,
              operations: [],
              toolCalls: [],
              reply: finalRes.reply || buildPartialProgressReply(limitHit.message),
            };
          }
          break;
        }

        // Mid-run steering hook: inject queued user guidance cleanly between loop turns.
        if (totalCalls > 0 && typeof consumeSteeringMessage === "function") {
          const steer = String(consumeSteeringMessage() || "").trim();
          if (steer) {
            const clippedSteer = typeof clipUtf8Bytes === "function" ? clipUtf8Bytes(steer, 4096) : clipCodePoints(steer, 2000);
            loopSteps.push({ role: "user", text: `[사용자 추가 지시] ${clippedSteer}` });
            onToolStep?.("사용자 추가 지시 반영");
            completedStepLabels.push("사용자 추가 지시 반영");
          }
        }

        // Proactive 2-stage pruning before hitting context overflow errors.
        if (loopSteps.length > 2 && typeof compactApi?.pruneLoopSteps === "function") {
          compactApi.pruneLoopSteps(loopSteps);
        }

        const reqId = totalCalls === 0 && !didOverflowCompact
          ? baseReq.requestId
          : newSubRequestId(totalCalls + (didOverflowCompact ? 50 : 0));
        onActiveRequestId?.(reqId);

        const defaultSchemaMode = baseReq.schemaMode || (baseReq.mode === "ask" || stepTurns > 0 ? "compact" : "full");
        const stepPatch = typeof prepareStep === "function"
          ? (prepareStep({
            stepIndex: stepTurns,
            callIndex: totalCalls,
            module: baseReq.module,
            mode: baseReq.mode,
            usage: { ...totalUsage },
            taint: taintTracker?.toWirePayload?.() || { integrity: "trusted", confidentiality: "O" },
          }) || {})
          : {};
        const planOverlay = planModeCtrl?.requestOverlay?.() || {};

        const payloadObj = {
          ...baseReq,
          ...planOverlay,
          requestId: reqId,
          history: priorHistory,
          schemaMode: stepPatch.schemaMode === "full" ? "full" : (stepPatch.schemaMode === "compact" ? "compact" : defaultSchemaMode),
          usageLimits,
          sessionTaint: taintTracker?.toWirePayload?.() || baseReq.sessionTaint || { integrity: "trusted", confidentiality: "O" },
        };
        if (Array.isArray(stepPatch.activeOps)) payloadObj.activeOps = stepPatch.activeOps;
        else if (Array.isArray(planOverlay.activeOps)) payloadObj.activeOps = planOverlay.activeOps;
        else if (Array.isArray(baseReq.activeOps)) payloadObj.activeOps = baseReq.activeOps;
        if (stepPatch.provider && typeof stepPatch.provider === "object") payloadObj.provider = stepPatch.provider;
        if (loopSteps.length > 0) payloadObj.loopSteps = loopSteps;
        if (streaming) payloadObj.stream = true;
        const payloadJson = JSON.stringify(payloadObj);
        const payloadBytes = utf8ByteLength(payloadJson);
        cumulativeBytes += payloadBytes;
        if (cumulativeBytes > MAX_CUMULATIVE_BYTES) {
          throw new Error("멀티턴 코파일럿 누적 요청 크기가 허용 상한(24MiB)을 초과했습니다.");
        }

        const session = streaming
          ? streamApi.createStreamSession({
            requestId: reqId,
            onText: (text) => onStreamText?.(text),
            onTelemetry: (ev) => onTelemetry?.({ ...ev, source: "stream", module: baseReq.module }),
          })
          : null;

        totalCalls += 1;
        let res;
        try {
          res = await invokeIpc(
            "run_smart_assistant",
            payloadJson,
            session ? { stream: { onPiece: (piece) => session.accept(piece) } } : undefined,
          );
        } catch (err) {
          if (isCancelled()) return null;
          if (
            !didOverflowCompact
            && compactApi?.isContextOverflowError?.(err)
            && (priorHistory.length > 0 || loopSteps.length > 0)
          ) {
            didOverflowCompact = true;
            cumulativeBytes = Math.max(0, cumulativeBytes - payloadBytes);
            const beforeCompactBytes = payloadBytes;
            const compacted = await runOverflowCompaction(
              baseReq,
              priorHistory,
              loopSteps,
              compactApi,
              newSubRequestId,
              onToolStep,
              onActiveRequestId,
            );
            priorHistory = compacted.history;
            recordUsage(compacted.usage);
            const afterCompactBytes = utf8ByteLength(JSON.stringify({ ...baseReq, history: priorHistory, loopSteps }));
            const compCheck = detector?.recordCompaction?.(beforeCompactBytes, afterCompactBytes);
            if (compCheck?.stuck) {
              stuckVerdict = compCheck;
              break;
            }
            if (isCancelled()) return null;
            continue;
          }
          throw err;
        }
        if (isCancelled()) return null;
        session?.finish();

        totalDropped += Number(res?.droppedOperations) || 0;
        recordUsage(res?.usage);
        if (hasUsage && typeof onUsageUpdate === "function") {
          onUsageUpdate({
            ...totalUsage,
            hasCost,
            lastContextTokens: (Number(res?.usage?.inputTokens) || 0) + (Number(res?.usage?.outputTokens) || 0),
          });
        }
        if (planModeCtrl?.isReadOnly?.()) {
          res = planModeCtrl.enforceModeOnResponse(res);
        }
        finalRes = res;

        const toolCalls = Array.isArray(res?.toolCalls) ? res.toolCalls : [];
        const ops = Array.isArray(res?.operations) ? res.operations : [];

        // 0a. Targeted structured-repair retry (counted against MAX_REPAIR_RETRIES, NOT stepTurns!).
        if (res?.needsStructuredRepair === true && repairRetries < MAX_REPAIR_RETRIES && totalCalls < MAX_TOTAL_LLM_CALLS) {
          repairRetries += 1;
          const mistake = detector?.recordMistake?.("structured_repair");
          if (mistake?.stuck) {
            stuckVerdict = mistake;
            break;
          }
          const hint = String(res?.repairHint || "유효한 단일 JSON 객체를 출력하십시오.").trim();
          onToolStep?.("구조화 출력 복구 재시도");
          const repairAssistant = clipCodePoints(String(res?.reply || "구조화 출력 오류"), 160);
          const repairUser = `[구조화 출력 복구 요청] ${hint}\n유효한 단일 JSON 객체(reply, operations 또는 toolCalls)만 다시 작성하십시오.`;
          if (compactor) compactor.pushStepPair(loopSteps, repairAssistant, repairUser);
          else loopSteps.push({ role: "assistant", text: repairAssistant }, { role: "user", text: repairUser });
          continue;
        }

        // 0b. Empty-reply 1~2x unpolluted retry (counted against MAX_EMPTY_RETRIES, NOT stepTurns!).
        if (
          !res?.truncated
          && !String(res?.reply || "").trim()
          && ops.length === 0
          && toolCalls.length === 0
          && emptyRetries < MAX_EMPTY_RETRIES
          && totalCalls < MAX_TOTAL_LLM_CALLS
        ) {
          emptyRetries += 1;
          const mistake = detector?.recordMistake?.("empty_reply");
          if (mistake?.stuck) {
            stuckVerdict = mistake;
            break;
          }
          continue;
        }

        // From here on, a normal step turn has completed.
        stepTurns += 1;
        const budgetMeter = `[예산: 단계 ${stepTurns}/${MAX_TURNS} · 누적 ${Math.round(cumulativeBytes / 1024)}KB/${Math.round(MAX_CUMULATIVE_BYTES / 1024)}KB]`;

        // 1. On-demand read/MCP tool execution (handles both pure toolCalls and mixed toolCalls+ops cleanly).
        if (toolCalls.length > 0 && !didFinalSynthesis) {
          // Check cross-turn doom-loop BEFORE executing repeated tool calls.
          if (detector) {
            let doom = null;
            for (const tc of toolCalls) {
              const check = detector.recordToolCall(tc);
              if (check?.stuck) {
                doom = check;
                break;
              }
            }
            if (doom) {
              stuckVerdict = doom;
              finalRes = {
                ...res,
                operations: [],
                toolCalls: [],
                reply: buildPartialProgressReply(doom.reason, toolCalls),
                stuckDetected: doom,
              };
              break;
            }
          }

          if (stepTurns < MAX_TURNS) {
            if (totalToolCallsExecuted + toolCalls.length > usageLimits.maxToolCalls) {
              usageLimitExceeded = {
                kind: "maxToolCalls",
                current: totalToolCallsExecuted + toolCalls.length,
                limit: usageLimits.maxToolCalls,
                message: `도구 호출 상한(${usageLimits.maxToolCalls}회)에 도달해 작업을 중단했습니다.`,
              };
              finalRes = {
                ...res,
                operations: [],
                toolCalls: [],
                reply: res?.reply || buildPartialProgressReply(usageLimitExceeded.message, toolCalls),
              };
              break;
            }
            totalToolCallsExecuted += toolCalls.length;
            detector?.recordProgress?.();
            onPresenceState?.("reading");
            const execRes = await executeToolCalls(baseReq.module, toolCalls, compactor, stepTurns, onTelemetry, onPlanStep);
            if (isCancelled()) return null;
            if (taintTracker && Array.isArray(execRes.toolResults)) {
              for (const tr of execRes.toolResults) {
                taintTracker.observeToolResult({ name: tr.name, source: tr.source, text: tr.output });
              }
            }
            const describeToolCall = host.__CONSORSOFFICE_COPILOT_STEP_LABELS__?.describeToolCall || (() => "문서 내용 확인");
            for (const tc of toolCalls) {
              const stepLabel = describeToolCall(tc);
              completedStepLabels.push(stepLabel);
              onToolStep?.(stepLabel);
              onTickerUpdate?.(stepLabel, { completed: false });
            }
            const calledNames = toolCalls
              .map((tc) => `${String(tc?.name || "")}(${formatToolArgsSummary(tc)})`)
              .join(", ");
            const actObs = detector?.recordActionObservation?.(calledNames, execRes.text);
            if (actObs?.stuck) {
              stuckVerdict = actObs;
              finalRes = {
                ...res,
                operations: [],
                toolCalls: [],
                reply: buildPartialProgressReply(actObs.reason, toolCalls),
                stuckDetected: actObs,
              };
              break;
            }
            const mixedNote = ops.length > 0
              ? "\n(추가 조회가 완료된 뒤 최종 operations를 함께 출력하십시오.)"
              : "";
            const stepAssistant = res?.reply
              ? `${String(res.reply).trim()}\n[조회 호출] ${calledNames}`
              : `[조회 호출] ${calledNames}`;
            const stepUser = `[도구 실행 결과]\n${execRes.text}\n위 조회 결과를 바탕으로 최종 답변·연산을 작성하십시오.${mixedNote}\n${budgetMeter}`;
            const stepExtra = {
              assistantText: stepAssistant,
              toolCalls: execRes.toolCalls,
              toolResults: execRes.toolResults,
              toolOutput: execRes.text,
            };
            if (compactor) {
              compactor.pushStepPair(loopSteps, stepAssistant, stepUser, stepExtra);
            } else {
              loopSteps.push(
                { role: "assistant", text: stepAssistant, assistantText: stepAssistant, toolCalls: execRes.toolCalls },
                { role: "user", text: stepUser, toolResults: execRes.toolResults, toolOutput: execRes.text },
              );
            }
            continue;
          }

          // Turn limit reached with pending toolCalls -> execute ONE final synthesis-only turn!
          if (!didFinalSynthesis && totalCalls < MAX_TOTAL_LLM_CALLS) {
            didFinalSynthesis = true;
            const pendingNames = toolCalls.map((tc) => String(tc?.name || "")).join(", ");
            const synthAssistant = res?.reply
              ? String(res.reply).trim()
              : `[추가 조회 요청 중단: ${pendingNames}]`;
            const synthUser = `[최종 요약 단계] 최대 조회 단계(${MAX_TURNS})에 도달했습니다. toolCalls 없이 지금까지 확인한 내용만으로 최종 답변 또는 완료 가능한 연산을 작성하십시오.`;
            if (compactor) compactor.pushStepPair(loopSteps, synthAssistant, synthUser);
            else loopSteps.push({ role: "assistant", text: synthAssistant }, { role: "user", text: synthUser });
            stepTurns = MAX_TURNS - 1; // Allow exactly 1 synthesis call
            continue;
          }
        }

        // 2. Rust droppedOperations feedback retry loop when engine returned droppedReasons.
        if (
          baseReq.mode === "edit"
          && ops.length === 0
          && (Number(res?.droppedOperations) || 0) > 0
          && Array.isArray(res?.droppedReasons)
          && res.droppedReasons.length > 0
          && dropRetries < MAX_LINT_RETRIES
          && !baseReq.command
          && stepTurns < MAX_TURNS
        ) {
          dropRetries += 1;
          const errSig = res.droppedReasons.slice(0, 4).join("|");
          const stuckErr = detector?.recordActionError?.("dropped_ops", errSig) || detector?.recordMistake?.("dropped_ops");
          if (stuckErr?.stuck) {
            stuckVerdict = stuckErr;
            break;
          }
          if (compactor?.summarizeDroppedOperations) {
            const pair = compactor.summarizeDroppedOperations(res);
            compactor.pushStepPair(loopSteps, pair.assistantText, pair.userText);
          } else {
            const reasons = res.droppedReasons.slice(0, 8).join("; ");
            loopSteps.push({ role: "assistant", text: String(res?.reply || "연산 검증 재시도") });
            loopSteps.push({ role: "user", text: `[엔진 연산 검증 거부] ${reasons}. 유효한 연산을 다시 작성하십시오.` });
          }
          continue;
        }

        // 3. Pre-apply self-review stage (PD-534): action-unit schema & cross-module dry-run verification.
        if (
          baseReq.mode === "edit"
          && ops.length > 0
          && !baseReq.command
          && (baseReq.module === "DOC" || baseReq.module === "HWP" || baseReq.module === "SLIDE" || baseReq.module === "SHEET" || baseReq.module === "BASE" || baseReq.module === "BOARD" || baseReq.module === "PDF")
        ) {
          onPresenceState?.("reviewing");
          const reviewStepId = `review_${stepTurns}_${lintRetries}`;
          onPlanStep?.({ stepId: reviewStepId, label: "변경 사항 자체 검토", status: "active" });
          const normalizedOps = copilotActions.normalizeOperations(baseReq.module, ops, params.frozenSelection);
          const reviewEditMode = host.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
          const allowFormulaToLiteral = isFormulaToLiteralIntent(baseReq.prompt);
          const verifyDomain = (m, list) => copilotActions.dryRunVerifyOperations(m, list, invokeIpc, {
            forInsertBelow: (m === "DOC" || m === "HWP") && reviewEditMode?.canInsertBelow?.(m, list) === true,
            allowFormulaToLiteral,
          });
          const gate = toolRegistry?.reviewOperations
            ? await toolRegistry.reviewOperations(baseReq.module, normalizedOps, { verifyDomain })
            : await verifyDomain(baseReq.module, normalizedOps);
          lastReview = gate || { ok: true, stage: "review", checkedCount: normalizedOps.length, issues: [] };
          if (isCancelled()) return null;
          onPlanStep?.({ stepId: reviewStepId, label: "변경 사항 자체 검토", status: "done" });
          if (gate && !gate.ok) {
            if (gate.issues.length > 0 && lintRetries < MAX_LINT_RETRIES && stepTurns < MAX_TURNS) {
              lintRetries += 1;
              const errSig = gate.issues.slice(0, 4).join("|");
              const stuckLint = detector?.recordActionError?.("lint_verify", errSig);
              if (stuckLint?.stuck) {
                stuckVerdict = stuckLint;
                reviewBlocked = true;
                break;
              }
              onToolStep?.("변경 사항 자체 검토");
              onPresenceState?.("reading");
              if (compactor) {
                const pair = compactor.summarizeValidationFailure(res, normalizedOps, gate.issues);
                compactor.pushStepPair(loopSteps, pair.assistantText, pair.userText);
              } else {
                const summary = gate.issues.slice(0, 6).join("; ");
                loopSteps.push({
                  role: "assistant",
                  text: JSON.stringify({ reply: res?.reply || "", operations: normalizedOps }),
                });
                loopSteps.push({
                  role: "user",
                  text: `[자동 검증 게이트 오류] ${summary}. 좌표·크기·수식 참조만 수정해 연산을 다시 생성하십시오.`,
                });
              }
              continue;
            }
            // Fail closed: never return unreviewed operations after retries are exhausted.
            reviewBlocked = true;
            onToolStep?.("변경 사항 자체 검토");
          }
        }

        break;
      }

      if (!finalRes) return null;
      const rawReply = String(finalRes?.reply || "").trim();
      const pendingAtExit = Array.isArray(finalRes?.toolCalls) ? finalRes.toolCalls : [];
      const resolvedReply = rawReply
        || (stuckVerdict?.reason ? buildPartialProgressReply(stuckVerdict.reason, pendingAtExit) : "")
        || (pendingAtExit.length > 0 || didFinalSynthesis
          ? buildPartialProgressReply("최대 조회 단계에 도달해 확인한 내용까지만 정리했습니다.", pendingAtExit)
          : "");
      const lastContextTokens = finalRes?.usage && typeof finalRes.usage === "object"
        ? (Number(finalRes.usage.inputTokens) || 0) + (Number(finalRes.usage.outputTokens) || 0)
        : 0;
      const finalUsage = hasUsage
        ? {
          inputTokens: totalUsage.inputTokens,
          outputTokens: totalUsage.outputTokens,
          cachedTokens: totalUsage.cachedTokens,
          cacheWriteTokens: totalUsage.cacheWriteTokens,
          reasoningTokens: totalUsage.reasoningTokens,
          ...(hasCost ? { costNanoUsd: totalUsage.costNanoUsd } : {}),
        }
        : undefined;
      return {
        ...finalRes,
        ...(resolvedReply ? { reply: resolvedReply } : {}),
        ...(reviewBlocked ? { operations: [], reviewBlocked: true } : {}),
        ...(stuckVerdict ? { stuckDetected: stuckVerdict } : {}),
        ...(usageLimitExceeded ? { usageLimitExceeded } : {}),
        ...(taintTracker ? { sessionTaint: taintTracker.toWirePayload() } : {}),
        droppedOperations: totalDropped,
        ...(lastReview ? { review: lastReview } : {}),
        ...(hasUsage ? { usage: finalUsage, lastContextTokens } : {}),
        ...(didOverflowCompact && priorHistory.length > 0 ? { compactedHistory: priorHistory } : {}),
      };
    }

    return {
      MAX_TURNS,
      MAX_EMPTY_RETRIES,
      MAX_REPAIR_RETRIES,
      MAX_CUMULATIVE_BYTES,
      runAgentTurn,
    };
  }

  verifyProposedOperations.findSpanWithFallback = findSpanWithFallback;
  verifyProposedOperations.lintHwpMultiPageTable = lintHwpMultiPageTable;
  verifyProposedOperations.wrapToolResultXml = wrapToolResultXml;
  verifyProposedOperations.escapeToolResultBody = escapeToolResultBody;
  verifyProposedOperations.stripSmugglingChars = stripSmugglingChars;
  verifyProposedOperations.isFormulaToLiteralIntent = isFormulaToLiteralIntent;
  verifyProposedOperations.DEFAULT_USAGE_LIMITS = DEFAULT_USAGE_LIMITS;

  host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__ = verifyProposedOperations;
  host.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__ = createCopilotAgentLoop;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
