(function (host) {
  "use strict";

  // Outline and document Navigation Pane (`탐색`: 제목 · 페이지 · 결과) extracted from `workspace-panels.js` (PD-479).
  // Bounded single-pass case-insensitive text search (no regex DoS) with strict result and query caps.

  const MAX_NAV_MATCHES = 500;
  const MAX_NAV_PAGES = 500;
  const MAX_NAV_QUERY_CHARS = 256;
  const MAX_OUTLINE_ITEMS = 5000;
  const SNIPPET_RADIUS = 24;
  const PAGE_EXCERPT_CHARS = 120;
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

  function renderListbox(document, listEl, items, options = {}) {
    const rows = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === "object");
    const onToggle = typeof options.onToggleCollapse === "function" ? options.onToggleCollapse : null;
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
      const labelText = typeof item.label === "string" ? item.label : String(item.label ?? "");
      if (item.hasDisclosureSpace) {
        if (item.hasChildren && onToggle && item.node) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "outline-disclosure";
          btn.setAttribute("aria-expanded", item.collapsed ? "false" : "true");
          btn.setAttribute("aria-label", item.collapsed ? "하위 제목 펼치기" : "하위 제목 접기");
          const chev = document.createElement("span");
          chev.className = item.collapsed ? "eo-chevron eo-chevron-right" : "eo-chevron";
          chev.setAttribute("aria-hidden", "true");
          btn.appendChild(chev);
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation?.();
            onToggle(item.node);
          });
          li.appendChild(btn);
        } else {
          const spacer = document.createElement("span");
          spacer.className = "outline-disclosure-spacer";
          spacer.setAttribute("aria-hidden", "true");
          li.appendChild(spacer);
        }
        const textSpan = document.createElement("span");
        textSpan.className = "outline-item-label";
        textSpan.textContent = labelText;
        li.appendChild(textSpan);
      } else {
        li.textContent = labelText;
      }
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
    let collapsedHeadings = new WeakSet();

    function docOutlineItems(withDisclosure = false) {
      const editor = document.getElementById("doc-editor");
      if (!editor) return [];
      const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
      const allItems = [];
      let activeIndex = -1;
      for (const h of document.querySelectorAll(OUTLINE_CANDIDATE_SELECTOR)) {
        if (model?.isOutlineExcludedNode?.(h, editor, isExcludedDocNode)) continue;
        const level = model?.outlineLevelOf?.(h) || 0;
        if (level < 1) continue;
        const text = (h.textContent || "").trim();
        if (!text) continue;
        if (h === activeDocHeading) activeIndex = allItems.length;
        allItems.push({
          label: text,
          level,
          node: h,
          hasChildren: false,
          collapsed: false,
          hasDisclosureSpace: withDisclosure,
          action: () => {
            activeDocHeading = h;
            h.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          },
          active: false,
        });
        if (allItems.length >= MAX_OUTLINE_ITEMS) break;
      }
      if (activeIndex >= 0) allItems[activeIndex].active = true;
      else {
        activeDocHeading = null;
        if (allItems.length > 0) allItems[0].active = true;
      }
      if (!withDisclosure) return allItems;
      for (let i = 0; i < allItems.length; i += 1) {
        const next = allItems[i + 1];
        if (next && next.level > allItems[i].level) {
          allItems[i].hasChildren = true;
          allItems[i].collapsed = collapsedHeadings.has(allItems[i].node);
        }
      }
      const visible = [];
      let hiddenAboveLevel = null;
      for (const item of allItems) {
        if (hiddenAboveLevel !== null) {
          if (item.level > hiddenAboveLevel) continue;
          hiddenAboveLevel = null;
        }
        visible.push(item);
        if (item.collapsed) hiddenAboveLevel = item.level;
      }
      return visible;
    }

    function toggleHeadingCollapse(node) {
      if (!node) return;
      if (collapsedHeadings.has(node)) collapsedHeadings.delete(node);
      else collapsedHeadings.add(node);
      const outlineList = document.getElementById("outline-list");
      if (!outlineList) return;
      const items = docOutlineItems(true);
      renderListbox(document, outlineList, items, { onToggleCollapse: toggleHeadingCollapse });
      const idx = items.findIndex((item) => item.node === node);
      if (idx >= 0) {
        outlineList.querySelectorAll(".outline-item")[idx]?.querySelector?.(".outline-disclosure")?.focus?.();
      }
    }

    function renderPagesList() {
      const listEl = document.getElementById("doc-nav-pages-list");
      const editor = document.getElementById("doc-editor");
      if (!listEl) return;
      const pagesApi = host.__CONSORSOFFICE_DOC_PAGES__;
      const rawCount = Number(pagesApi?.pageCount?.()) || 0;
      const pageCount = Math.max(1, Math.min(MAX_NAV_PAGES, rawCount || 1));
      const curPage = Math.max(1, Math.min(pageCount, Number(pagesApi?.currentPage?.()) || 1));
      const blocks = Array.isArray(pagesApi?.blockPages?.()) ? pagesApi.blockPages() : [];
      const firstByPage = new Map();
      const textByPage = new Map();
      for (const entry of blocks) {
        const start = Math.max(1, Math.min(pageCount, Number(entry?.page) || 1));
        const end = Math.max(start, Math.min(pageCount, Number(entry?.endPage ?? start)));
        const txt = String(entry?.el?.textContent || "").replace(/\s+/g, " ").trim();
        for (let pg = start; pg <= end; pg += 1) {
          if (!firstByPage.has(pg) && entry?.el) firstByPage.set(pg, entry.el);
          if (txt && (textByPage.get(pg) || "").length < PAGE_EXCERPT_CHARS) {
            const prev = textByPage.get(pg) || "";
            const next = prev ? prev + " " + txt : txt;
            textByPage.set(pg, next.slice(0, PAGE_EXCERPT_CHARS));
          }
        }
      }
      if (!textByPage.size && editor) {
        const fallback = String(editor.textContent || "").replace(/\s+/g, " ").trim().slice(0, PAGE_EXCERPT_CHARS);
        if (fallback) textByPage.set(1, fallback);
      }
      listEl.replaceChildren();
      listEl.setAttribute("role", "listbox");
      if (!listEl.getAttribute("aria-label")) listEl.setAttribute("aria-label", "페이지");
      if (!listEl.dataset.keysBound) {
        listEl.dataset.keysBound = "true";
        listEl.addEventListener("keydown", (event) => {
          const rows = Array.from(listEl.querySelectorAll(".outline-page-item"));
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
        });
      }
      for (let pg = 1; pg <= pageCount; pg += 1) {
        const li = document.createElement("li");
        const active = pg === curPage;
        li.className = "outline-page-item" + (active ? " active" : "");
        li.dataset.page = String(pg);
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", active ? "true" : "false");
        li.setAttribute("aria-label", `${pg}페이지`);
        li.tabIndex = active ? 0 : -1;
        const thumb = document.createElement("span");
        thumb.className = "outline-page-thumb";
        const excerpt = document.createElement("span");
        excerpt.className = "outline-page-excerpt";
        excerpt.textContent = textByPage.get(pg) || "";
        thumb.appendChild(excerpt);
        const num = document.createElement("span");
        num.className = "outline-page-num";
        num.textContent = String(pg);
        li.appendChild(thumb);
        li.appendChild(num);
        li.addEventListener("click", () => {
          for (const el of listEl.querySelectorAll(".outline-page-item")) {
            el.classList.remove("active");
            el.setAttribute("aria-selected", "false");
            el.tabIndex = -1;
          }
          li.classList.add("active");
          li.setAttribute("aria-selected", "true");
          li.tabIndex = 0;
          const sheet = editor?.parentElement?.querySelectorAll?.(".doc-page-sheet")?.[pg - 1]
            || document.querySelectorAll(".doc-page-sheet")?.[pg - 1];
          const target = sheet || firstByPage.get(pg) || editor;
          target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
        });
        listEl.appendChild(li);
      }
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

    function buildOutlineItems(mod, withDisclosure = false) {
      const ext = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.outlineItems?.(mod);
      if (Array.isArray(ext)) return ext;
      if (mod === "DOC" || mod === "HWP") return docOutlineItems(withDisclosure);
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
      const tabPages = document.getElementById("doc-nav-tab-pages");
      const tabResults = document.getElementById("doc-nav-tab-results");
      const paneHeadings = document.getElementById("doc-nav-pane-headings");
      const panePages = document.getElementById("doc-nav-pane-pages");
      const paneResults = document.getElementById("doc-nav-pane-results");
      if (!tabHeadings || !tabResults || !paneHeadings || !paneResults) return;
      const mode = tabName === "results" ? "results" : (tabName === "pages" && tabPages && panePages ? "pages" : "headings");
      const tabPairs = [
        [tabHeadings, paneHeadings, mode === "headings"],
        [tabPages, panePages, mode === "pages"],
        [tabResults, paneResults, mode === "results"],
      ];
      for (const [tab, pane, on] of tabPairs) {
        if (!tab || !pane) continue;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.tabIndex = on ? 0 : -1;
        pane.hidden = !on;
      }
      if (mode === "pages") {
        renderPagesList();
      } else if (mode === "results") {
        runDocSearch();
        if (focus) document.getElementById("doc-nav-search-input")?.focus?.();
      }
    }

    function selectNavTab(tabName) {
      const next = tabName === "results" ? "results" : tabName === "pages" ? "pages" : "headings";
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
      collapsedHeadings = new WeakSet();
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
      const dialogOpen = Boolean(document.getElementById("outline-dialog")?.open);
      if (q && outlineWordDoc && dialogOpen && activeNavTab !== "results") {
        activeNavTab = "results";
        applyNavTab("results", false);
      }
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
      const searchRow = document.getElementById("doc-nav-search-row");
      const title = document.getElementById("outline-dialog-title");
      const dialog = document.getElementById("outline-dialog");
      if (outlineModule !== mod || outlineWordDoc !== isWordDoc) {
        outlineModule = mod;
        outlineWordDoc = isWordDoc;
        activeDocHeading = null;
        collapsedHeadings = new WeakSet();
        resetDocSearchState();
        activeNavTab = "headings";
      }
      dialog?.classList.toggle("doc-outline", isWordDoc);
      if (tabs) tabs.hidden = !isWordDoc;
      if (searchRow) searchRow.hidden = !isWordDoc;
      if (title) title.textContent = isWordDoc ? "탐색" : "문서 개요";
      dialog?.setAttribute("aria-label", isWordDoc ? "탐색" : "문서 개요");
      applyNavTab(isWordDoc ? activeNavTab : "headings", false);
      renderListbox(
        document,
        outlineList,
        buildOutlineItems(mod, isWordDoc),
        isWordDoc ? { onToggleCollapse: toggleHeadingCollapse } : undefined,
      );
    }

    return { renderModuleOutline, runDocSearch, selectNavTab, resetOutlineState };
  }

  host.__CONSORSOFFICE_DOC_NAV_PANE__ = {
    createDocNavPane,
    searchDocMatches,
    MAX_NAV_MATCHES,
    MAX_NAV_PAGES,
    MAX_NAV_QUERY_CHARS,
    MAX_OUTLINE_ITEMS,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
