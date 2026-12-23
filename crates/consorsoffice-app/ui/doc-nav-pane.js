(function (host) {
  "use strict";

  // Outline and document Navigation Pane (`탐색`: 제목 · 결과) extracted from `workspace-panels.js` (PD-479).
  // Bounded single-pass case-insensitive text search (no regex DoS) with strict result and query caps.

  const MAX_NAV_MATCHES = 500;
  const MAX_NAV_QUERY_CHARS = 256;
  const MAX_OUTLINE_ITEMS = 5000;
  const SNIPPET_RADIUS = 24;
  const NAV_SEARCH_DEBOUNCE_MS = 120;
  const OUTLINE_KEY_STEP = { ArrowDown: 1, ArrowUp: -1 };
  const OUTLINE_CANDIDATE_SELECTOR = "#doc-editor h1, #doc-editor h2, #doc-editor h3, #doc-editor h4, #doc-editor h5, #doc-editor h6, #doc-editor [data-eo-outline]";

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
    const rows = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === "object");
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
    const tabStop = Math.max(0, rows.findIndex((item) => item.active));
    for (const [index, item] of rows.entries()) {
      const li = document.createElement("li");
      li.className = "outline-item" + (item.active ? " active" : "");
      li.textContent = typeof item.label === "string" ? item.label : String(item.label ?? "");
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

    let activeDocHeading = null;

    function docOutlineItems() {
      const editor = document.getElementById("doc-editor");
      if (!editor) return [];
      const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
      const items = [];
      let activeIndex = -1;
      for (const h of document.querySelectorAll(OUTLINE_CANDIDATE_SELECTOR)) {
        if (model?.isOutlineExcludedNode?.(h, editor, isExcludedDocNode)) continue;
        const level = model?.outlineLevelOf?.(h) || 0;
        if (level < 1) continue;
        const text = (h.textContent || "").trim();
        if (!text) continue;
        if (h === activeDocHeading) activeIndex = items.length;
        items.push({
          label: text,
          level,
          action: () => {
            activeDocHeading = h;
            h.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          },
          active: false,
        });
        if (items.length >= MAX_OUTLINE_ITEMS) break;
      }
      if (activeIndex >= 0) items[activeIndex].active = true;
      else {
        activeDocHeading = null;
        if (items.length > 0) items[0].active = true;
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
      const allKeys = Object.keys(sheetDataStore || {});
      const visibleRaw = host.__CONSORSOFFICE_SHEET_TAB_STRIP__?.visibleOf?.(allKeys);
      const visibleKeys = Array.isArray(visibleRaw) ? visibleRaw : allKeys;
      const items = visibleKeys.map((sName, idx) => ({
        label: idx + 1 + ". " + (tabLabels.get(sName) || sName),
        action: () => switchSheetTabQuietly(sName),
        active: curSheet === sName,
      }));
      const namesRaw = host.__CONSORSOFFICE_SHEET_NAMES__?.getAll?.();
      const names = Array.isArray(namesRaw) ? namesRaw : [];
      names.forEach((def) => {
        if (!def || typeof def.name !== "string" || typeof def.refersTo !== "string") return;
        const name = def.name.trim();
        const refersTo = def.refersTo.trim();
        if (!name || !refersTo) return;
        items.push({
          label: "이름: " + name + " (" + refersTo + ")",
          action: () => sheetController.updateSheetSelectionAndAggregates(refersTo.replace(/^=?([^!]+!)?/, "") || "A1"),
          active: false,
        });
      });
      const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
      visibleKeys.forEach((sName) => {
        const tables = layoutApi?.tablesOf?.(sName);
        if (!Array.isArray(tables)) return;
        tables.forEach((tbl) => {
          if (!tbl || typeof tbl !== "object") return;
          const name = (typeof tbl.name === "string" && tbl.name.trim())
            || (typeof tbl.ref === "string" && tbl.ref.trim())
            || sName;
          items.push({
            label: "표: " + name,
            action: () => switchSheetTabQuietly(sName),
            active: false,
          });
        });
      });
      return items;
    }

    function slideOutlineItems() {
      const curSlideIdx = getActiveSlideIndex();
      const deck = Array.isArray(slideDeckState) ? slideDeckState : [];
      return deck.map((s, idx) => ({
        label: idx + 1 + ". " + (typeof s?.title === "string" ? s.title : ""),
        action: () => switchToSlideIndex(idx),
        active: idx === curSlideIdx,
      }));
    }

    function buildOutlineItems(mod) {
      const ext = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.outlineItems?.(mod);
      if (Array.isArray(ext)) return ext;
      if (mod === "DOC" || mod === "HWP") return docOutlineItems();
      if (mod === "SHEET") return sheetOutlineItems();
      if (mod === "SLIDE") return slideOutlineItems();
      if (mod === "PDF") {
        const outlines = getPdfOutlines?.();
        const nodes = Array.isArray(outlines) ? outlines : [];
        return nodes.map((node, idx) => {
          const rawLevel = typeof node?.level === "number" && Number.isFinite(node.level) ? Math.trunc(node.level) : 1;
          const level = Math.max(1, Math.min(16, rawLevel));
          const title = typeof node?.title === "string" ? node.title : "";
          return {
            label: "  ".repeat(level - 1) + title,
            action: () => document.getElementById("pdf-page-card")?.focus?.(),
            active: idx === 0,
          };
        });
      }
      return [];
    }

    let activeNavTab = "headings";

    function applyNavTab(tabName, focus) {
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
        if (focus) document.getElementById("doc-nav-search-input")?.focus?.();
      }
    }

    function selectNavTab(tabName) {
      const next = tabName === "results" ? "results" : "headings";
      activeNavTab = next;
      applyNavTab(next, next === "results");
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

    function resetDocSearchState() {
      cancelSearchTimer();
      lastSearchQuery = null;
      const input = document.getElementById("doc-nav-search-input");
      if (input) input.value = "";
      const countEl = document.getElementById("doc-nav-search-count");
      if (countEl) countEl.textContent = "";
      document.getElementById("doc-nav-search-list")?.replaceChildren();
    }

    function resetOutlineState() {
      activeDocHeading = null;
      activeNavTab = "headings";
      outlineModule = null;
      outlineWordDoc = null;
      resetDocSearchState();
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
    let outlineModule = null;
    let outlineWordDoc = null;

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
      const dialog = document.getElementById("outline-dialog");
      if (outlineModule !== mod || outlineWordDoc !== isWordDoc) {
        outlineModule = mod;
        outlineWordDoc = isWordDoc;
        activeDocHeading = null;
        resetDocSearchState();
        activeNavTab = "headings";
      }
      dialog?.classList.toggle("doc-outline", isWordDoc);
      if (tabs) tabs.hidden = !isWordDoc;
      if (title) title.textContent = isWordDoc ? "탐색" : "문서 개요";
      dialog?.setAttribute("aria-label", isWordDoc ? "탐색" : "문서 개요");
      applyNavTab(isWordDoc ? activeNavTab : "headings", false);
      renderListbox(document, outlineList, buildOutlineItems(mod));
    }

    return { renderModuleOutline, runDocSearch, selectNavTab, resetOutlineState };
  }

  host.__CONSORSOFFICE_DOC_NAV_PANE__ = {
    createDocNavPane,
    searchDocMatches,
    MAX_NAV_MATCHES,
    MAX_NAV_QUERY_CHARS,
    MAX_OUTLINE_ITEMS,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
