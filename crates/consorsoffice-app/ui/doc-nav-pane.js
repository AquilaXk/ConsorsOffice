(function (host) {
  "use strict";

  // Outline and document Navigation Pane (`탐색`: 제목 · 결과) extracted from `workspace-panels.js` (PD-479).
  // Bounded single-pass case-insensitive text search (no regex DoS) with strict result and query caps.

  const MAX_NAV_MATCHES = 500;
  const MAX_NAV_QUERY_CHARS = 256;
  const SNIPPET_RADIUS = 24;
  const NAV_SEARCH_DEBOUNCE_MS = 120;
  const OUTLINE_KEY_STEP = { ArrowDown: 1, ArrowUp: -1 };

  // Non-modal docked navigation pane (PD-493): keeps the outline/results pane docked open on jump.
  function activateOutlineItem(listEl, li, item) {
    for (const el of listEl.querySelectorAll(".outline-item")) {
      el.classList.remove("active");
      el.setAttribute("aria-selected", "false");
      el.tabIndex = -1;
    }
    li.classList.add("active");
    li.setAttribute("aria-selected", "true");
    li.tabIndex = 0;
    if (typeof item.action === "function") item.action();
  }

  // Arrow keys move between entries (roving tabindex), Home/End jump, Enter/Space pick.
  function onOutlineKeydown(event, listEl) {
    const rows = Array.from(listEl.querySelectorAll(".outline-item"));
    const at = rows.indexOf(event.target);
    if (at < 0) return;
    let next = null;
    if (OUTLINE_KEY_STEP[event.key]) next = rows[Math.max(0, Math.min(rows.length - 1, at + OUTLINE_KEY_STEP[event.key]))];
    else if (event.key === "Home") next = rows[0];
    else if (event.key === "End") next = rows[rows.length - 1];
    else if (event.key === "Enter" || event.key === " ") return void (event.preventDefault(), event.target.click());
    else return;
    event.preventDefault();
    for (const row of rows) row.tabIndex = row === next ? 0 : -1;
    next.focus();
  }

  function renderListbox(document, listEl, items) {
    listEl.replaceChildren();
    listEl.setAttribute("role", "listbox");
    if (!listEl.getAttribute("aria-label") && !listEl.getAttribute("aria-labelledby")) {
      const heading = document.getElementById("outline-dialog-title")?.textContent?.trim();
      listEl.setAttribute("aria-label", heading || "문서 개요");
    }
    if (!listEl.dataset.keysBound) {
      listEl.dataset.keysBound = "true";
      listEl.addEventListener("keydown", (event) => onOutlineKeydown(event, listEl));
    }
    const tabStop = Math.max(0, items.findIndex((item) => item.active));
    for (const [index, item] of items.entries()) {
      const li = document.createElement("li");
      li.className = "outline-item" + (item.active ? " active" : "");
      li.textContent = item.label;
      if (item.level) li.dataset.eoLevel = String(item.level);
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", item.active ? "true" : "false");
      li.tabIndex = index === tabStop ? 0 : -1;
      li.addEventListener("click", () => activateOutlineItem(listEl, li, item));
      listEl.appendChild(li);
    }
  }

  function buildSnippet(text, start, end) {
    const clean = String(text || "");
    const lo = Math.max(0, start - SNIPPET_RADIUS);
    const hi = Math.min(clean.length, end + SNIPPET_RADIUS);
    const prefix = lo > 0 ? "…" : "";
    const suffix = hi < clean.length ? "…" : "";
    return prefix + clean.slice(lo, hi).replaceAll(/\s+/g, " ").trim() + suffix;
  }

  const BLOCK_BREAK_RE = /^(P|H[1-6]|LI|TD|TH|TR|BLOCKQUOTE|PRE|DIV|DT|DD|FIGCAPTION|BR|HR)$/;

  // Builds a UTF-16 offset map from lowercased string indices back to original `raw` indices
  // only when `toLowerCase()` changes string length (e.g. Turkish `İ` -> `i\u0307`).
  function buildLowerMap(raw, lower) {
    if (lower.length === raw.length) return null;
    const map = new Int32Array(lower.length + 1);
    let li = 0;
    for (let ri = 0; ri < raw.length; ri += 1) {
      const piece = raw[ri].toLowerCase();
      for (let k = 0; k < piece.length && li < lower.length; k += 1) {
        map[li] = ri;
        li += 1;
      }
    }
    while (li <= lower.length) {
      map[li] = raw.length;
      li += 1;
    }
    return map;
  }

  function locateInSegments(segments, pos, isEnd) {
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const hit = isEnd ? (pos > seg.lo && pos <= seg.hi) : (pos >= seg.lo && pos < seg.hi);
      if (hit) {
        const rel = pos - seg.lo;
        const origOffset = seg.map ? seg.map[rel] : rel;
        return { node: seg.node, offset: origOffset, rawPos: seg.rawLo + origOffset };
      }
    }
    const last = segments[segments.length - 1];
    return { node: last.node, offset: last.raw.length, rawPos: last.rawLo + last.raw.length };
  }

  function flushBlockMatches(segments, needle, matches) {
    if (segments.length === 0) return false;
    let blockLower = "";
    let blockRaw = "";
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      seg.lo = blockLower.length;
      seg.rawLo = blockRaw.length;
      blockLower += seg.lower;
      blockRaw += seg.raw;
      seg.hi = blockLower.length;
    }
    let from = 0;
    while (from <= blockLower.length - needle.length) {
      const at = blockLower.indexOf(needle, from);
      if (at < 0) break;
      if (matches.length >= MAX_NAV_MATCHES) return true;
      const end = at + needle.length;
      const sLoc = locateInSegments(segments, at, false);
      const eLoc = locateInSegments(segments, end, true);
      matches.push({
        node: sLoc.node,
        start: sLoc.offset,
        endNode: eLoc.node,
        end: eLoc.offset,
        snippet: buildSnippet(blockRaw, sLoc.rawPos, eLoc.rawPos),
      });
      from = end;
    }
    return false;
  }

  function searchDocMatches(root, query, isExcluded) {
    const needle = String(query || "").slice(0, MAX_NAV_QUERY_CHARS).trim().toLowerCase();
    if (!root || !needle) return { matches: [], truncated: false };
    const matches = [];
    let truncated = false;
    let segments = [];
    const flush = () => {
      if (segments.length === 0) return false;
      const hitCap = flushBlockMatches(segments, needle, matches);
      segments = [];
      if (hitCap) truncated = true;
      return hitCap;
    };
    const stack = Array.from(root.childNodes || []).reverse();
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (node === null) continue;
      if (node.__flushBlock === true) {
        if (flush()) return { matches, truncated };
        continue;
      }
      if (node.nodeType === 1) {
        if (isExcluded?.(node)) continue;
        const isBlock = BLOCK_BREAK_RE.test((node.tagName || "").toUpperCase());
        if (isBlock && flush()) return { matches, truncated };
        const kids = node.childNodes;
        if (isBlock) stack.push({ __flushBlock: true });
        if (kids && kids.length > 0) {
          for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
        }
        continue;
      }
      if (node.nodeType !== 3) continue;
      const raw = String(node.nodeValue ?? "");
      if (!raw) continue;
      const lower = raw.toLowerCase();
      segments.push({ node, raw, lower, map: buildLowerMap(raw, lower), lo: 0, hi: 0, rawLo: 0 });
    }
    flush();
    return { matches, truncated };
  }

  function selectMatch(document, match) {
    const editor = document.getElementById("doc-editor");
    editor?.focus?.();
    const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
    const range = document.createRange?.();
    if (sel && range && match?.node) {
      try {
        range.setStart(match.node, match.start);
        range.setEnd(match.endNode || match.node, match.end);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {
        // Detached node in synthetic DOM: fallback to scrolling parent below.
      }
    }
    const parentEl = match?.node?.nodeType === 1 ? match.node : match?.node?.parentNode;
    parentEl?.scrollIntoView?.({ block: "nearest" });
  }

  function createDocNavPane(deps) {
    const {
      document,
      sheetDataStore,
      slideDeckState,
      sheetController,
      getActiveSheetName,
      getActiveSlideIndex,
      switchToSlideIndex,
      getPdfOutlines,
      isExcludedDocNode,
    } = deps;

    function docOutlineItems() {
      const headings = document.querySelectorAll("#doc-editor h1, #doc-editor h2, #doc-editor h3, #doc-editor h4, #doc-editor h5, #doc-editor h6");
      const items = [];
      for (const h of headings) {
        const text = (h.textContent || "").trim();
        if (!text) continue;
        const level = Number(String(h.tagName || "H1")[1]) || 1;
        items.push({
          label: text,
          level,
          action: () => h.scrollIntoView?.({ behavior: "smooth", block: "nearest" }),
          active: items.length === 0,
        });
      }
      return items;
    }

    function switchSheetTabQuietly(sName) {
      void sheetController.switchSheetTab(sName).catch(() => {});
    }

    function sheetOutlineItems() {
      const curSheet = getActiveSheetName();
      const tabLabels = new Map();
      for (const btn of document.querySelectorAll("#sheet-tab-bar .sheet-tab-btn[data-sheet-tab]")) {
        tabLabels.set(btn.dataset.sheetTab, (btn.textContent || "").trim());
      }
      const allKeys = Object.keys(sheetDataStore);
      const visibleKeys = host.__CONSORSOFFICE_SHEET_TAB_STRIP__?.visibleOf?.(allKeys) || allKeys;
      const items = visibleKeys.map((sName, idx) => ({
        label: idx + 1 + ". " + (tabLabels.get(sName) || sName),
        action: () => switchSheetTabQuietly(sName),
        active: curSheet === sName,
      }));
      const names = host.__CONSORSOFFICE_SHEET_NAMES__?.getAll?.() || [];
      names.forEach((def) => {
        if (!def?.name || !def?.refersTo) return;
        items.push({
          label: "이름: " + def.name + " (" + def.refersTo + ")",
          action: () => sheetController.updateSheetSelectionAndAggregates(String(def.refersTo).replace(/^=?([^!]+!)?/, "") || "A1"),
          active: false,
        });
      });
      const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
      visibleKeys.forEach((sName) => {
        (layoutApi?.tablesOf?.(sName) || []).forEach((tbl) => {
          items.push({
            label: "표: " + (tbl.name || tbl.ref || sName),
            action: () => switchSheetTabQuietly(sName),
            active: false,
          });
        });
      });
      return items;
    }

    function slideOutlineItems() {
      const curSlideIdx = getActiveSlideIndex();
      return slideDeckState.map((s, idx) => ({
        label: idx + 1 + ". " + s.title,
        action: () => switchToSlideIndex(idx),
        active: idx === curSlideIdx,
      }));
    }

    function buildOutlineItems(mod) {
      const ext = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.outlineItems?.(mod);
      if (ext) return ext;
      if (mod === "DOC" || mod === "HWP") return docOutlineItems();
      if (mod === "SHEET") return sheetOutlineItems();
      if (mod === "SLIDE") return slideOutlineItems();
      if (mod === "PDF") {
        return (getPdfOutlines?.() || []).map((node, idx) => ({
          label: "  ".repeat(Math.max(0, Number(node.level || 1) - 1)) + String(node.title || ""),
          action: () => document.getElementById("pdf-page-card")?.focus?.(),
          active: idx === 0,
        }));
      }
      return [];
    }

    function selectNavTab(tabName) {
      const tabHeadings = document.getElementById("doc-nav-tab-headings");
      const tabResults = document.getElementById("doc-nav-tab-results");
      const paneHeadings = document.getElementById("doc-nav-pane-headings");
      const paneResults = document.getElementById("doc-nav-pane-results");
      if (!tabHeadings || !tabResults || !paneHeadings || !paneResults) return;
      const isResults = tabName === "results";
      tabHeadings.classList.toggle("active", !isResults);
      tabHeadings.setAttribute("aria-selected", isResults ? "false" : "true");
      tabHeadings.tabIndex = isResults ? -1 : 0;
      tabResults.classList.toggle("active", isResults);
      tabResults.setAttribute("aria-selected", isResults ? "true" : "false");
      tabResults.tabIndex = isResults ? 0 : -1;
      paneHeadings.hidden = isResults;
      paneResults.hidden = !isResults;
      if (isResults) {
        runDocSearch();
        document.getElementById("doc-nav-search-input")?.focus?.();
      }
    }

    let searchTimer = null;
    let searchTrailing = false;
    let lastSearchQuery = null;
    const setTimer = (fn, ms) => (typeof host.setTimeout === "function" ? host.setTimeout(fn, ms) : setTimeout(fn, ms));
    const clearTimer = (id) => (typeof host.clearTimeout === "function" ? host.clearTimeout(id) : clearTimeout(id));

    function runDocSearchNow() {
      const input = document.getElementById("doc-nav-search-input");
      const countEl = document.getElementById("doc-nav-search-count");
      const listEl = document.getElementById("doc-nav-search-list");
      const editor = document.getElementById("doc-editor");
      if (!input || !listEl) return;
      const q = String(input.value || "").slice(0, MAX_NAV_QUERY_CHARS).trim();
      lastSearchQuery = q;
      if (!q) {
        if (countEl) countEl.textContent = "";
        listEl.replaceChildren();
        return;
      }
      const { matches, truncated } = searchDocMatches(editor, q, isExcludedDocNode);
      if (countEl) countEl.textContent = truncated ? `${matches.length}+개 결과` : `${matches.length}개 결과`;
      const items = matches.map((m, idx) => ({
        label: m.snippet,
        action: () => selectMatch(document, m),
        active: idx === 0,
      }));
      renderListbox(document, listEl, items);
    }

    function cancelSearchTimer() {
      if (searchTimer !== null) {
        clearTimer(searchTimer);
        searchTimer = null;
      }
      searchTrailing = false;
    }

    function runDocSearch() {
      cancelSearchTimer();
      runDocSearchNow();
    }

    function finishSearchWindow() {
      searchTimer = null;
      if (!searchTrailing) return;
      searchTrailing = false;
      const input = document.getElementById("doc-nav-search-input");
      const q = String(input?.value || "").slice(0, MAX_NAV_QUERY_CHARS).trim();
      if (q !== lastSearchQuery) runDocSearchNow();
    }

    function scheduleDocSearch() {
      const input = document.getElementById("doc-nav-search-input");
      const q = String(input?.value || "").slice(0, MAX_NAV_QUERY_CHARS).trim();
      if (searchTimer !== null) {
        if (!q) {
          runDocSearch();
          return;
        }
        clearTimer(searchTimer);
        searchTrailing = true;
        searchTimer = setTimer(finishSearchWindow, NAV_SEARCH_DEBOUNCE_MS);
        return;
      }
      runDocSearchNow();
      searchTimer = setTimer(finishSearchWindow, NAV_SEARCH_DEBOUNCE_MS);
    }

    function ensureNavBound() {
      const tabs = document.getElementById("doc-nav-tabs");
      if (!tabs || tabs.dataset.bound === "1") return;
      tabs.dataset.bound = "1";
      tabs.addEventListener("click", (ev) => {
        const btn = ev.target?.closest?.("[data-nav-tab]");
        if (btn) selectNavTab(btn.dataset.navTab);
      });
      tabs.addEventListener("keydown", (ev) => {
        const btns = Array.from(tabs.querySelectorAll("[data-nav-tab]"));
        const at = btns.indexOf(ev.target);
        if (at < 0) return;
        let next = null;
        if (ev.key === "ArrowRight") next = btns[(at + 1) % btns.length];
        else if (ev.key === "ArrowLeft") next = btns[(at - 1 + btns.length) % btns.length];
        else if (ev.key === "Home") next = btns[0];
        else if (ev.key === "End") next = btns.at(-1);
        if (!next) return;
        ev.preventDefault();
        selectNavTab(next.dataset.navTab);
        next.focus();
      });
      const input = document.getElementById("doc-nav-search-input");
      input?.addEventListener("input", scheduleDocSearch);
    }

    let pendingOutlineMod = null;
    let outlineHydrateHooked = false;

    function renderModuleOutline(mod) {
      pendingOutlineMod = mod;
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.isPending?.("outline-dialog", document)) {
        if (!outlineHydrateHooked) {
          outlineHydrateHooked = true;
          lazy.onHydrate("outline-dialog", () => {
            if (pendingOutlineMod !== null) renderModuleOutline(pendingOutlineMod);
          }, document);
        }
        return;
      }
      const outlineList = document.getElementById("outline-list");
      if (!outlineList) return;
      ensureNavBound();
      const editor = document.getElementById("doc-editor");
      const isWordDoc = mod === "DOC" && editor?.dataset?.eoDocFlavor !== "pages";
      const tabs = document.getElementById("doc-nav-tabs");
      const title = document.getElementById("outline-dialog-title");
      document.getElementById("outline-dialog")?.classList.toggle("doc-outline", isWordDoc);
      if (tabs) tabs.hidden = !isWordDoc;
      if (title) title.textContent = isWordDoc ? "탐색" : "문서 개요";
      selectNavTab("headings");
      renderListbox(document, outlineList, buildOutlineItems(mod));
    }

    return { renderModuleOutline, runDocSearch, selectNavTab };
  }

  host.__CONSORSOFFICE_DOC_NAV_PANE__ = {
    createDocNavPane,
    searchDocMatches,
    MAX_NAV_MATCHES,
    MAX_NAV_QUERY_CHARS,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
