// 참조 구현: FIDES 이중 축 정보 흐름 제어 격자(Integrity x Confidentiality Most-Restrictive-Wins)
// 및 다중 문서 출처 좌표(Provenance Citation) 결정적 검증 패턴.
//
// 세션 오염 상태(trusted/untrusted x O/S/C)를 단조 증가로 추적해 외부 입력 유입 시
// 외부 MCP·링크·네트워크 수식 싱크에 승인 또는 차단을 강제하고,
// 응답 내 [파일명#pN]·[시트!A1] 인용을 로드된 원문과 결정적으로 대조한다.

(function (host) {
  "use strict";

  const INTEGRITY_RANK = Object.freeze({ trusted: 0, untrusted: 1 });
  const CONF_RANK = Object.freeze({ O: 0, S: 1, C: 2 });
  const MAX_REASONS = 32;
  const MAX_CITATIONS = 64;
  const MAX_SOURCE_TEXT_SCAN = 65536;

  function normalizeIntegrity(raw) {
    return String(raw || "").trim().toLowerCase() === "untrusted" ? "untrusted" : "trusted";
  }

  function normalizeConfidentiality(raw) {
    const u = String(raw || "").trim().toUpperCase();
    if (u === "C" || u === "CONFIDENTIAL") return "C";
    if (u === "S" || u === "SENSITIVE" || u === "PRIVATE") return "S";
    return "O";
  }

  function createTaintTracker(initial = {}) {
    let integrity = normalizeIntegrity(initial.integrity);
    let confidentiality = normalizeConfidentiality(initial.confidentiality);
    const reasons = [];

    function pushReason(text) {
      const clean = String(text || "").trim();
      if (!clean || reasons.includes(clean)) return;
      if (reasons.length < MAX_REASONS) reasons.push(clean);
    }

    function markUntrusted(reason) {
      integrity = "untrusted";
      if (reason) pushReason(`untrusted:${reason}`);
      return getState();
    }

    function raiseConfidentiality(level, reason) {
      const next = normalizeConfidentiality(level);
      if (CONF_RANK[next] > CONF_RANK[confidentiality]) {
        confidentiality = next;
        if (reason) pushReason(`conf:${next}:${reason}`);
      }
      return getState();
    }

    function observeMentions(mentions) {
      for (const m of Array.isArray(mentions) ? mentions : []) {
        if (!m || typeof m !== "object") continue;
        const kind = String(m.kind || "").toLowerCase();
        if (m.untrusted === true || kind === "file" || kind === "workspace" || kind === "external") {
          markUntrusted(m.label || kind || "mention");
        }
        if (m.confidentiality) {
          raiseConfidentiality(m.confidentiality, m.label || kind);
        }
      }
      return getState();
    }

    function observeToolResult(info) {
      if (!info || typeof info !== "object") return getState();
      const source = String(info.source || "").toLowerCase();
      const name = String(info.name || "").toLowerCase();
      if (source === "mcp" || name.startsWith("mcp__")) {
        markUntrusted(name || "mcp");
      } else if (name === "search_pdf_pages" || name === "copilot_workspace_search" || info.untrusted === true) {
        markUntrusted(name || "external_doc");
      }
      if (info.confidentiality) {
        raiseConfidentiality(info.confidentiality, name || source);
      }
      return getState();
    }

    function observePiiSummary(summary) {
      if (!summary || typeof summary !== "object") return getState();
      const total = Number(summary.total) || 0;
      if (total > 0) {
        const hasStrict = (Number(summary.rrn) || 0) > 0
          || (Number(summary.card) || 0) > 0
          || (Number(summary.passport) || 0) > 0
          || (Number(summary.account) || 0) > 0;
        raiseConfidentiality(hasStrict ? "C" : "S", "pii");
      }
      return getState();
    }

    function getState() {
      return {
        integrity,
        confidentiality,
        reasons: [...reasons],
      };
    }

    function toWirePayload() {
      return { integrity, confidentiality };
    }

    function checkSink(sink = {}) {
      const kind = String(sink.kind || "").toLowerCase();
      const isUntrusted = INTEGRITY_RANK[integrity] > 0;
      const isConfidential = CONF_RANK[confidentiality] >= CONF_RANK.C;

      if (kind === "remote_egress" && isUntrusted && isConfidential) {
        return {
          allowed: false,
          requiresApproval: true,
          reason: "기밀(C) 문서와 비신뢰 입력이 혼재되어 외부 전송이 차단되었습니다.",
        };
      }
      if (kind === "mcp") {
        if (isUntrusted) {
          return {
            allowed: false,
            requiresApproval: true,
            reason: "비신뢰 입력을 읽은 세션에서는 외부 MCP 호출 시 명시 승인이 필요합니다.",
          };
        }
        return { allowed: sink.approvalTier === "allow", requiresApproval: sink.approvalTier !== "allow", reason: "" };
      }
      if (kind === "external_url" || kind === "network_formula") {
        if (isUntrusted || sink.unattributed === true) {
          return {
            allowed: false,
            requiresApproval: true,
            reason: "외부 링크·네트워크 수식은 명시 검토 승인이 필요합니다.",
          };
        }
      }
      return { allowed: true, requiresApproval: false, reason: "" };
    }

    function reset(next = {}) {
      integrity = normalizeIntegrity(next.integrity);
      confidentiality = normalizeConfidentiality(next.confidentiality);
      reasons.length = 0;
      return getState();
    }

    return {
      markUntrusted,
      raiseConfidentiality,
      observeMentions,
      observeToolResult,
      observePiiSummary,
      getState,
      toWirePayload,
      checkSink,
      reset,
    };
  }

  function normalizeSourceKey(raw) {
    return String(raw || "").trim().toLowerCase();
  }

  function extractClaimNumbers(sentence) {
    const out = [];
    const re = /\b\d[\d,.]{1,20}\b/g;
    let m;
    while ((m = re.exec(sentence)) !== null && out.length < 8) {
      const compact = m[0].replace(/,/g, "");
      if (compact.length >= 2) out.push(compact);
    }
    return out;
  }

  /**
   * 응답 텍스트의 출처 좌표 인용(`[file#pN]`, `[file#pN:A1]`, `[Sheet!A1]`)을
   * 실제 로드된 소스 목록과 결정적으로 대조해 오귀속(misgrounded) 인용을 표시한다.
   */
  function verifyProvenanceCitations(replyText, loadedSources) {
    const text = String(replyText || "");
    const sources = Array.isArray(loadedSources) ? loadedSources : [];
    const citations = [];
    const seen = new Set();

    // 1. Bracketed file#pN(:coord) or Sheet!Coord
    const bracketRe = /\[([^\[\]\r\n]{1,120})\]/g;
    let m;
    while ((m = bracketRe.exec(text)) !== null && citations.length < MAX_CITATIONS) {
      const inner = m[1].trim();
      const pageMatch = /^([^#\r\n]+?)#p(\d{1,5})(?::([A-Za-z]{1,3}\d{1,7}))?$/i.exec(inner);
      if (pageMatch) {
        const key = `${inner}@${m.index}`;
        if (!seen.has(key)) {
          seen.add(key);
          citations.push({
            raw: m[0],
            kind: "file_page",
            sourceKey: normalizeSourceKey(pageMatch[1]),
            page: Number(pageMatch[2]),
            coord: pageMatch[3] ? pageMatch[3].toUpperCase() : "",
            index: m.index,
          });
        }
        continue;
      }
      const cellMatch = /^([^!\r\n]+?)!([A-Za-z]{1,3}\d{1,7}(?::[A-Za-z]{1,3}\d{1,7})?)$/.exec(inner);
      if (cellMatch) {
        const key = `${inner}@${m.index}`;
        if (!seen.has(key)) {
          seen.add(key);
          citations.push({
            raw: m[0],
            kind: "sheet_cell",
            sourceKey: normalizeSourceKey(cellMatch[1]),
            page: null,
            coord: cellMatch[2].toUpperCase(),
            index: m.index,
          });
        }
      }
    }

    if (citations.length === 0) {
      return { ok: true, totalCitations: 0, verified: [], ungrounded: [] };
    }

    const verified = [];
    const ungrounded = [];

    for (const cit of citations) {
      const matched = sources.filter((src) => {
        if (!src || typeof src !== "object") return false;
        const candidates = [src.sourceId, src.file, src.sheet, src.label]
          .map(normalizeSourceKey)
          .filter(Boolean);
        if (!candidates.some((c) => c === cit.sourceKey || c.endsWith("/" + cit.sourceKey))) {
          return false;
        }
        if (cit.page !== null && src.page !== undefined && src.page !== null) {
          if (Number(src.page) !== cit.page) return false;
        }
        if (cit.coord && src.coord) {
          if (String(src.coord).trim().toUpperCase() !== cit.coord) return false;
        }
        return true;
      });

      if (matched.length === 0) {
        ungrounded.push({ raw: cit.raw, reason: "일치하는 로드된 출처 좌표를 찾을 수 없습니다." });
        continue;
      }

      // Check numeric claims in the local sentence clause immediately preceding the citation
      // (stopping at the previous sentence boundary or prior citation bracket).
      const rawWindowStart = Math.max(0, cit.index - 80);
      const rawPrefix = text.slice(rawWindowStart, cit.index);
      const lastBoundary = Math.max(
        rawPrefix.lastIndexOf("]"),
        rawPrefix.lastIndexOf("\n"),
        rawPrefix.lastIndexOf(". "),
        rawPrefix.lastIndexOf("! "),
        rawPrefix.lastIndexOf("? "),
      );
      const localClause = lastBoundary >= 0 ? rawPrefix.slice(lastBoundary + 1) : rawPrefix;
      const claimNums = extractClaimNumbers(localClause);
      if (claimNums.length > 0) {
        const combinedSrc = matched
          .map((s) => String(s.text || s.snippet || "").slice(0, MAX_SOURCE_TEXT_SCAN))
          .join("\n")
          .replace(/,/g, "");
        const missingNum = claimNums.find((num) => !combinedSrc.includes(num));
        if (missingNum) {
          ungrounded.push({
            raw: cit.raw,
            reason: `인용 수치(${missingNum})가 출처 원문에서 확인되지 않았습니다.`,
          });
          continue;
        }
      }

      verified.push({ raw: cit.raw, matchedCount: matched.length });
    }

    return {
      ok: ungrounded.length === 0,
      totalCitations: citations.length,
      verified,
      ungrounded,
    };
  }

  host.__CONSORSOFFICE_COPILOT_TAINT_GUARD__ = Object.freeze({
    INTEGRITY_RANK,
    CONF_RANK,
    normalizeIntegrity,
    normalizeConfidentiality,
    createTaintTracker,
    verifyProvenanceCitations,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
