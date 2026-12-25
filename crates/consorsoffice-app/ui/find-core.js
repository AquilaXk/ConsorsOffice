// Shared DOC and SHEET plain-text search core: NFC normalization, literal pattern matching,
// segment offset bisecting, incremental block match cache, and prefix-sum navigation index.
(function (host) {
  "use strict";

  const MAX_QUERY_CHARS = 256;
  const MAX_MATCHES = 100000;
  const SEARCH_BUDGET_MS = 1500;
  const MSG_TOO_LONG = "찾을 내용이 너무 깁니다 (최대 " + MAX_QUERY_CHARS + "자)";
  const MSG_INVALID = "찾을 내용이 올바르지 않습니다";
  const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

  function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function buildMatcher(options) {
    if (!options || typeof options !== "object" || Array.isArray(options)) return { ok: false, error: MSG_INVALID };
    const { query, matchCase = false, wholeCell = false, wholeWord = false, ignoreSpace = false, ignorePunct = false } = options;
    if (typeof query !== "string") return { ok: false, error: MSG_INVALID };
    if ([matchCase, wholeCell, wholeWord, ignoreSpace, ignorePunct].some((flag) => typeof flag !== "boolean")) {
      return { ok: false, error: MSG_INVALID };
    }
    if (CONTROL_CHARS.test(query)) return { ok: false, error: MSG_INVALID };
    const text = query.normalize("NFC");
    if (text === "") return { ok: true, empty: true, key: "" };
    if (text.length > MAX_QUERY_CHARS) return { ok: false, error: MSG_TOO_LONG };
    let body;
    let gap = "";
    if (ignoreSpace || ignorePunct) {
      const ignored = (ignoreSpace ? "\\s" : "") + (ignorePunct ? "\\p{P}\\p{S}" : "");
      const chars = Array.from(text.replace(new RegExp("[" + ignored + "]+", "gu"), ""));
      if (chars.length === 0) return { ok: true, empty: true, key: "" };
      gap = "[" + ignored + "]*";
      body = chars.map(escapeRegExp).join(gap);
    } else {
      body = escapeRegExp(text);
    }
    let source = wholeCell ? "^" + gap + body + gap + "$" : body;
    if (wholeWord) source = "(?<![\\p{L}\\p{N}_])(?:" + source + ")(?![\\p{L}\\p{N}_])";
    const optionKey = (wholeWord ? "d" : "n") + (ignoreSpace ? "s" : "n") + (ignorePunct ? "p" : "n");
    return {
      ok: true,
      // nosemgrep: detect-non-literal-regexp source는 escapeRegExp를 거친 리터럴 검색어이고 길이는 MAX_QUERY_CHARS로 막혀 있다
      re: new RegExp(source, matchCase ? "gu" : "giu"),
      key: (matchCase ? "C" : "c") + (wholeCell ? "W" : "p") + optionKey + text,
    };
  }

  function validateEditList(edits) {
    if (!Array.isArray(edits)) throw new TypeError("invalid find edits");
    if (edits.length > MAX_MATCHES) throw new RangeError("too many find edits");
    let prevStart = -1;
    let prevEnd = 0;
    for (const edit of edits) {
      if (!edit || typeof edit !== "object" || Array.isArray(edit)) throw new TypeError("invalid find edit");
      const { start, end, value } = edit;
      if (!Number.isInteger(start) || !Number.isInteger(end)) throw new TypeError("invalid find edit range");
      if (start < 0 || end < start) throw new RangeError("invalid find edit range");
      if (start <= prevStart || start < prevEnd) throw new RangeError("overlapping or duplicate find edits");
      if (typeof value !== "string" || CONTROL_CHARS.test(value)) throw new TypeError("invalid find replacement");
      prevStart = start;
      prevEnd = end;
    }
    return edits;
  }

  function assertPlan(plan) {
    if (!Array.isArray(plan)) throw new TypeError("invalid find plan");
    if (plan.length > MAX_MATCHES) throw new RangeError("too many find targets");
    const seen = new Set();
    let total = 0;
    for (const item of plan) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new TypeError("invalid find target");
      const { id } = item;
      if (typeof id === "string") {
        if (id === "") throw new TypeError("invalid find target");
      } else if (typeof id !== "object" || id === null) {
        throw new TypeError("invalid find target");
      }
      if (seen.has(id)) throw new RangeError("duplicate find target");
      seen.add(id);
      validateEditList(item.edits);
      total += item.edits.length;
      if (total > MAX_MATCHES) throw new RangeError("too many find edits");
    }
    return plan;
  }

  function matchesOf(text, matcher, limit = MAX_MATCHES, allowProbe = false) {
    if (typeof text !== "string") throw new TypeError("invalid find text");
    if (!Number.isInteger(limit) || limit < 0 || limit > (allowProbe ? MAX_MATCHES + 1 : MAX_MATCHES)) throw new RangeError("invalid find limit");
    if (!matcher || typeof matcher !== "object") throw new TypeError("invalid find matcher");
    const out = [];
    if (matcher.empty === true || text === "" || limit === 0) return out;
    if (typeof matcher.re?.exec !== "function") throw new TypeError("invalid find matcher");
    const re = matcher.re;
    re.lastIndex = 0;
    let m = re.exec(text);
    while (m !== null && out.length < limit) {
      out.push({ start: m.index, end: m.index + m[0].length });
      m = re.exec(text);
    }
    return out;
  }

  function segmentStarts(segments) {
    if (!Array.isArray(segments) || segments.some((segment) => typeof segment !== "string")) {
      throw new TypeError("invalid find segments");
    }
    const starts = new Array(segments.length);
    let offset = 0;
    for (let i = 0; i < segments.length; i += 1) {
      starts[i] = offset;
      offset += segments[i].length;
    }
    return starts;
  }

  function segmentAt(starts, offset, forEnd = false) {
    if (!Array.isArray(starts) || starts.length === 0 || starts.some((start) => !Number.isInteger(start) || start < 0)) {
      throw new TypeError("invalid segment starts");
    }
    if (!Number.isInteger(offset) || offset < 0) throw new RangeError("invalid find offset");
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (forEnd ? starts[mid] < offset : starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function applyEdits(segments, edits) {
    if (!Array.isArray(segments) || segments.some((segment) => typeof segment !== "string")) {
      throw new TypeError("invalid find segments");
    }
    validateEditList(edits);
    const out = segments.slice();
    if (edits.length === 0) return out;
    if (segments.length === 0) throw new RangeError("find edits without segments");
    const textLength = segments.reduce((total, segment) => total + segment.length, 0);
    if (edits[edits.length - 1].end > textLength) throw new RangeError("find edit out of range");
    const starts = segmentStarts(segments);
    for (let e = edits.length - 1; e >= 0; e -= 1) {
      const { start, end, value } = edits[e];
      const first = segmentAt(starts, start);
      const last = Math.max(first, segmentAt(starts, end, true));
      const head = out[first].slice(0, start - starts[first]);
      if (first === last) {
        out[first] = head + value + out[first].slice(end - starts[first]);
        continue;
      }
      out[first] = head + value;
      for (let s = first + 1; s < last; s += 1) out[s] = "";
      out[last] = out[last].slice(end - starts[last]);
    }
    return out;
  }

  function lowerBoundStarts(hits, offset) {
    let lo = 0;
    let hi = hits.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (hits[mid].start < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function createFindIndex(now = () => Date.now()) {
    let ids = [];
    let texts = [];
    let matches = [];
    let capped = [];
    let prefix = [0];
    let slotOf = new Map();
    let matcherKey = "";
    let revision = 0;

    function setBlocks(blocks) {
      if (!Array.isArray(blocks)) throw new TypeError("invalid find blocks");
      const seen = new Set();
      for (const block of blocks) {
        if (!block || typeof block !== "object" || Array.isArray(block)) throw new TypeError("invalid find block");
        const { id, text } = block;
        if (typeof text !== "string") throw new TypeError("invalid find block text");
        if (typeof id === "string") {
          if (id === "") throw new TypeError("invalid find block id");
        } else if (typeof id !== "object" || id === null) {
          throw new TypeError("invalid find block id");
        }
        if (seen.has(id)) throw new RangeError("duplicate find block id");
        seen.add(id);
      }
      const n = blocks.length;
      if (n === ids.length) {
        let same = true;
        for (let i = 0; i < n; i += 1) {
          if (ids[i] !== blocks[i].id || texts[i] !== blocks[i].text) { same = false; break; }
        }
        if (same) return;
      }
      const nextIds = new Array(n);
      const nextTexts = new Array(n);
      const nextMatches = new Array(n);
      const nextCapped = new Array(n);
      const nextSlots = new Map();
      for (let i = 0; i < n; i += 1) {
        const { id, text } = blocks[i];
        const prevSlot = slotOf.get(id);
        // A capped block was scanned only up to the cap relative to the old block order; a changed block list scans it again.
        const reused = prevSlot !== undefined && texts[prevSlot] === text && capped[prevSlot] !== true;
        nextIds[i] = id;
        nextTexts[i] = text;
        nextMatches[i] = reused ? matches[prevSlot] : null;
        nextCapped[i] = false;
        nextSlots.set(id, i);
      }
      ids = nextIds;
      texts = nextTexts;
      matches = nextMatches;
      capped = nextCapped;
      slotOf = nextSlots;
      revision += 1;
    }

    function updateBlock(id, text) {
      if (typeof text !== "string") throw new TypeError("invalid find block text");
      const i = slotOf.get(id);
      if (i === undefined) throw new Error("unknown find block");
      if (texts[i] === text) return;
      texts[i] = text;
      matches[i] = null;
      capped[i] = false;
      revision += 1;
    }

    function search(matcher) {
      if (!matcher || typeof matcher !== "object" || typeof matcher.key !== "string") {
        throw new TypeError("invalid find matcher");
      }
      if (matcher.empty !== true && typeof matcher.re?.exec !== "function") throw new TypeError("invalid find matcher");
      if (matcher.key !== matcherKey) {
        matcherKey = matcher.key;
        matches.fill(null);
        capped.fill(false);
      }
      const deadline = now() + SEARCH_BUDGET_MS;
      let totalMatches = 0;
      let complete = true;
      let overCap = false;
      prefix = new Array(matches.length + 1);
      for (let i = 0; i < matches.length; i += 1) {
        prefix[i] = totalMatches;
        if (capped[i]) {
          overCap = true;
          complete = false;
        }
        if (matches[i] === null) {
          // Once one block proved the result exceeds the cap, the later blocks need no scan. A result at
          // exactly MAX_MATCHES stays complete; only one more match turns it into N+.
          if (overCap || now() > deadline) {
            complete = false;
            continue;
          }
          const remaining = Math.max(0, MAX_MATCHES - totalMatches);
          const found = matchesOf(texts[i], matcher, remaining + 1, true);
          if (found.length > remaining) {
            matches[i] = found.slice(0, remaining);
            capped[i] = true;
            overCap = true;
            complete = false;
          } else {
            matches[i] = found;
          }
        }
        const next = totalMatches + matches[i].length;
        if (next > MAX_MATCHES) {
          totalMatches = MAX_MATCHES;
          overCap = true;
          complete = false;
        } else {
          totalMatches = next;
        }
      }
      prefix[matches.length] = totalMatches;
      return { total: totalMatches, complete };
    }

    function total() {
      return prefix[prefix.length - 1];
    }

    function at(n) {
      if (!Number.isInteger(n) || n < 0 || n >= total()) return null;
      let lo = 0;
      let hi = matches.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (prefix[mid] <= n) lo = mid;
        else hi = mid - 1;
      }
      const hit = matches[lo]?.[n - prefix[lo]];
      return hit ? { index: n, id: ids[lo], start: hit.start, end: hit.end } : null;
    }

    function neighbour(id, offset, forward) {
      if (!Number.isInteger(offset) || offset < 0) throw new RangeError("invalid find offset");
      const count = total();
      const block = slotOf.get(id);
      if (count === 0 || block === undefined) return count === 0 ? -1 : (forward ? 0 : count - 1);
      const before = lowerBoundStarts(matches[block] || [], offset);
      return forward ? (prefix[block] + before) % count : (prefix[block] + before - 1 + count) % count;
    }

    function matchesInBlock(id) {
      const i = slotOf.get(id);
      return i === undefined ? [] : matches[i] || [];
    }

    function blockText(id) {
      const i = slotOf.get(id);
      return i === undefined ? "" : texts[i];
    }

    return { setBlocks, updateBlock, search, total, at, neighbour, matchesInBlock, blockText, blockIds: () => ids, revision: () => revision };
  }

  host.__CONSORSOFFICE_FIND_CORE__ = {
    MAX_QUERY_CHARS, MAX_MATCHES, SEARCH_BUDGET_MS,
    buildMatcher, matchesOf,
    segmentStarts, segmentAt, applyEdits, assertPlan, createFindIndex,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
