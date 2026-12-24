// Shared DOC and SHEET plain-text search core: NFC normalization, literal pattern matching,
// segment offset bisecting, incremental block match cache, and prefix-sum navigation index.
(function (host) {
  "use strict";

  const MAX_QUERY_CHARS = 256;
  const MAX_MATCHES = 100000;
  const SEARCH_BUDGET_MS = 1500;
  const MSG_TOO_LONG = "찾을 내용이 너무 깁니다 (최대 " + MAX_QUERY_CHARS + "자)";

  function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function buildMatcher({ query, matchCase = false, wholeCell = false, wholeWord = false, ignoreSpace = false, ignorePunct = false }) {
    const text = String(query ?? "").normalize("NFC");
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

  function matchesOf(text, matcher, limit = MAX_MATCHES) {
    const out = [];
    if (matcher.empty || text === "") return out;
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
    const starts = new Array(segments.length);
    let offset = 0;
    for (let i = 0; i < segments.length; i += 1) {
      starts[i] = offset;
      offset += segments[i].length;
    }
    return starts;
  }

  function segmentAt(starts, offset, forEnd = false) {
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
    const out = segments.slice();
    if (edits.length === 0 || segments.length === 0) return out;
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
      const i = slotOf.get(id);
      if (i === undefined || texts[i] === text) return;
      texts[i] = text;
      matches[i] = null;
      capped[i] = false;
      revision += 1;
    }

    function search(matcher) {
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
          const found = matchesOf(texts[i], matcher, remaining + 1);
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
      if (n < 0 || n >= total()) return null;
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
    segmentStarts, segmentAt, applyEdits, createFindIndex,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
