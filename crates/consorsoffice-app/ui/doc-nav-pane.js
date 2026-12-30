(function (host) {
  "use strict";

  // Outline and document Navigation Pane (`탐색`: 제목 · 페이지 · 결과) extracted from `workspace-panels.js` (PD-479).
  // Bounded single-pass case-insensitive text search (no regex DoS) with strict result and query caps.

  const MAX_NAV_MATCHES = 500;
  const MAX_NAV_PAGES = 500;
  const MAX_NAV_QUERY_CHARS = 256;
  const MAX_OUTLINE_ITEMS = 5000;
  const MAX_WILDCARD_SPAN = 64;
  const SNIPPET_RADIUS = 24;
  const PAGE_EXCERPT_CHARS = 120;
  const NAV_SEARCH_DEBOUNCE_MS = 120;
  const STORAGE_SEARCH_OPTS_KEY = "consorsoffice.doc.navSearchOptions";
  const STORAGE_VISIBLE_LEVELS_KEY = "consorsoffice.doc.navVisibleLevels";
  const OUTLINE_KEY_STEP = { ArrowDown: 1, ArrowUp: -1 };
  const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
  const OUTLINE_CANDIDATE_SELECTOR = "#doc-editor h1, #doc-editor h2, #doc-editor h3, #doc-editor h4, #doc-editor h5, #doc-editor h6, #doc-editor [data-eo-outline]";
  const OBJECT_SEARCH_SPECS = [
    { key: "graphics", label: "그래픽(G)", shortLabel: "그래픽", selector: "img, figure[data-eo-shape], figure[data-eo-ext-img-target], figure[data-eo-chart], .eo-textbox" },
    { key: "tables", label: "표(T)", shortLabel: "표", selector: "table" },
    { key: "equations", label: "수식(E)", shortLabel: "수식", selector: "span[data-eo-omml], .eo-math" },
    { key: "notes", label: "각주/미주(N)", shortLabel: "각주/미주", selector: 'sup[data-eo-note-kind="footnote"], sup[data-eo-note-kind="endnote"]' },
    { key: "comments", label: "메모(C)", shortLabel: "메모", selector: "[data-eo-comment-id], .eo-comment-point" },
  ];

  // PD-1038 / PD-1087: top-of-document bar+arrow button, previous/next result arrows, magnifier+options dropdown,
  // triangular disclosure toggles, heading drag-and-drop section reordering, and the 11-item heading context menu.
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

  // Arrow keys move between entries (roving tabindex), Alt+Shift+Up/Down reorders heading sections, Home/End jump, Enter/Space pick.
  function onOutlineKeydown(event, listEl) {
    const rows = Array.from(listEl.querySelectorAll(".outline-item"));
    const at = rows.indexOf(event.target);
    if (at < 0) return;
    if (event.altKey && event.shiftKey && OUTLINE_KEY_STEP[event.key] && typeof listEl.__onKeyboardReorder === "function") {
      event.preventDefault();
      listEl.__onKeyboardReorder(at, OUTLINE_KEY_STEP[event.key]);
      return;
    }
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

  function clearDropIndicators(listEl) {
    for (const row of listEl.querySelectorAll(".outline-item")) {
      row.classList.remove("drop-before", "drop-after", "is-dragging");
    }
  }

  function renderListbox(document, listEl, items, options = {}) {
    const rows = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === "object");
    const onToggle = typeof options.onToggleCollapse === "function" ? options.onToggleCollapse : null;
    const onReorder = typeof options.onReorderHeading === "function" ? options.onReorderHeading : null;
    const canDrop = typeof options.canDropHeading === "function" ? options.canDropHeading : null;
    const icons = host.__CONSORSOFFICE_ICONS__;
    listEl.__onKeyboardReorder = typeof options.onKeyboardReorder === "function" ? options.onKeyboardReorder : null;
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
    let draggedNode = null;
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
          const iconName = item.collapsed ? "nav-disclosure-closed" : "nav-disclosure-open";
          const iconEl = document.createElement("span");
          iconEl.className = "eo-icon";
          iconEl.dataset.icon = iconName;
          iconEl.setAttribute("aria-hidden", "true");
          icons?.setIcon?.(document, iconEl, iconName);
          btn.appendChild(iconEl);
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
      if (onReorder && item.node) {
        li.draggable = true;
        li.dataset.outlineIdx = String(index);
        li.addEventListener("dragstart", (ev) => {
          draggedNode = item.node;
          li.classList.add("is-dragging");
          ev.dataTransfer?.setData?.("text/plain", String(index));
          if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
        });
        li.addEventListener("dragover", (ev) => {
          if (!draggedNode || draggedNode === item.node) return;
          if (canDrop && !canDrop(draggedNode, item.node)) return;
          ev.preventDefault?.();
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
          const rect = li.getBoundingClientRect?.();
          const mid = rect ? rect.top + rect.height / 2 : 0;
          const after = rect ? (Number(ev.clientY) || 0) >= mid : false;
          li.classList.toggle("drop-before", !after);
          li.classList.toggle("drop-after", after);
        });
        li.addEventListener("dragleave", () => {
          li.classList.remove("drop-before", "drop-after");
        });
        li.addEventListener("drop", (ev) => {
          ev.preventDefault?.();
          const src = draggedNode;
          const after = li.classList.contains("drop-after");
          draggedNode = null;
          clearDropIndicators(listEl);
          if (src && src !== item.node) onReorder(src, item.node, after ? "after" : "before");
        });
        li.addEventListener("dragend", () => {
          draggedNode = null;
          clearDropIndicators(listEl);
        });
      }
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

  function isWordBoundary(text, start, end) {
    const prev = start > 0 ? text[start - 1] : "";
    const next = end < text.length ? text[end] : "";
    return (!prev || !WORD_CHAR_RE.test(prev)) && (!next || !WORD_CHAR_RE.test(next));
  }

  // Linear-time bounded wildcard matcher (`*` matches 0..MAX_WILDCARD_SPAN chars, `?` matches 1 char).
  // No backtracking or RegExp construction: immune to ReDoS on adversarial input.
  function matchWildcardAt(haystack, start, pattern, wholeWord = false) {
    if (wholeWord && start > 0 && WORD_CHAR_RE.test(haystack[start - 1])) return -1;
    const maxEnd = Math.min(haystack.length, start + pattern.length + MAX_WILDCARD_SPAN * 2);
    let states = new Set([start]);
    for (let pi = 0; pi < pattern.length; pi += 1) {
      const ch = pattern[pi];
      const next = new Set();
      if (ch === "*") {
        for (const pos of states) {
          const limit = Math.min(maxEnd, pos + MAX_WILDCARD_SPAN);
          for (let k = pos; k <= limit; k += 1) next.add(k);
        }
      } else if (ch === "?") {
        for (const pos of states) {
          if (pos < maxEnd) next.add(pos + 1);
        }
      } else {
        for (const pos of states) {
          if (pos < maxEnd && haystack[pos] === ch) next.add(pos + 1);
        }
      }
      if (next.size === 0) return -1;
      states = next;
    }
    let best = -1;
    for (const pos of states) {
      if (pos <= start) continue;
      if (wholeWord && !isWordBoundary(haystack, start, pos)) continue;
      if (best < 0 || pos < best) best = pos;
    }
    return best;
  }

  function flushBlockMatches(segments, needle, matches, options = {}) {
    if (segments.length === 0) return false;
    const matchCase = options.matchCase === true;
    const wholeWord = options.wholeWord === true;
    const useWildcards = options.useWildcards === true && (needle.includes("*") || needle.includes("?"));
    let blockHay = "";
    let blockRaw = "";
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      seg.lo = blockHay.length;
      seg.rawLo = blockRaw.length;
      blockHay += matchCase ? seg.raw : seg.lower;
      blockRaw += seg.raw;
      seg.hi = blockHay.length;
    }
    if (useWildcards) {
      let from = 0;
      while (from < blockHay.length) {
        const end = matchWildcardAt(blockHay, from, needle, wholeWord);
        if (end <= from) {
          from += 1;
          continue;
        }
        if (matches.length >= MAX_NAV_MATCHES) return true;
        const sLoc = locateInSegments(segments, from, false, matchCase);
        const eLoc = locateInSegments(segments, end, true, matchCase);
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
    let from = 0;
    while (from <= blockHay.length - needle.length) {
      const at = blockHay.indexOf(needle, from);
      if (at < 0) break;
      const end = at + needle.length;
      if (wholeWord && !isWordBoundary(blockHay, at, end)) {
        from = at + 1;
        continue;
      }
      if (matches.length >= MAX_NAV_MATCHES) return true;
      const sLoc = locateInSegments(segments, at, false, matchCase);
      const eLoc = locateInSegments(segments, end, true, matchCase);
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

  function searchDocMatches(root, query, isExcluded, options = {}) {
    const matchCase = options?.matchCase === true;
    const rawNeedle = String(query || "").slice(0, MAX_NAV_QUERY_CHARS).trim();
    const needle = matchCase ? rawNeedle : rawNeedle.toLowerCase();
    if (!root || !needle) return { matches: [], truncated: false };
    const matches = [];
    let truncated = false;
    let segments = [];
    const flush = () => {
      if (segments.length === 0) return false;
      const hitCap = flushBlockMatches(segments, needle, matches, options);
      segments = [];
      if (hitCap) truncated = true;
      return hitCap;
    };
    const stack = Array.from(root.childNodes || []).reverse();
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (node.__flushBlock === true) {
        if (flush()) return { matches, truncated };
        continue;
      }
      if (node.nodeType === 1) {
        const tag = (node.tagName || "").toUpperCase();
        if (tag === "SVG" || node.classList?.contains?.("doc-warp-layer") || isExcluded?.(node)) continue;
        const isBlock = BLOCK_BREAK_RE.test(tag);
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
      const lower = matchCase ? raw : raw.toLowerCase();
      segments.push({ node, raw, lower, map: matchCase ? null : buildLowerMap(raw, lower), lo: 0, hi: 0, rawLo: 0 });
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
    let manuallyCollapsedHeadings = new WeakSet();
    const visibleHeadingLevels = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const navSearchOptions = { matchCase: false, wholeWord: false, useWildcards: false };
    let currentOutlineItems = [];
    let searchItems = [];
    let searchIndex = -1;
    let navMenuDismissBound = false;

    function loadPersistedNavPrefs() {
      try {
        const rawOpts = host.localStorage?.getItem?.(STORAGE_SEARCH_OPTS_KEY);
        if (rawOpts) {
          const parsed = JSON.parse(rawOpts);
          if (parsed && typeof parsed === "object") {
            navSearchOptions.matchCase = parsed.matchCase === true;
            navSearchOptions.wholeWord = parsed.wholeWord === true;
            navSearchOptions.useWildcards = parsed.useWildcards === true;
          }
        }
        const rawLevels = host.localStorage?.getItem?.(STORAGE_VISIBLE_LEVELS_KEY);
        if (rawLevels) {
          const arr = JSON.parse(rawLevels);
          if (Array.isArray(arr)) {
            const clean = arr.filter((n) => Number.isInteger(n) && n >= 1 && n <= 9);
            if (clean.length > 0) {
              visibleHeadingLevels.clear();
              for (const n of clean) visibleHeadingLevels.add(n);
            }
          }
        }
      } catch {
        // Ignore unavailable or malformed localStorage.
      }
    }

    function saveNavSearchOptions() {
      try {
        host.localStorage?.setItem?.(STORAGE_SEARCH_OPTS_KEY, JSON.stringify(navSearchOptions));
      } catch {
        // Ignore quota/sandbox errors.
      }
    }

    function saveVisibleHeadingLevels() {
      try {
        host.localStorage?.setItem?.(STORAGE_VISIBLE_LEVELS_KEY, JSON.stringify([...visibleHeadingLevels].sort((a, b) => a - b)));
      } catch {
        // Ignore quota/sandbox errors.
      }
    }

    function syncSearchOptionCheckboxes() {
      const c = document.getElementById("doc-nav-opt-case");
      const w = document.getElementById("doc-nav-opt-word");
      const r = document.getElementById("doc-nav-opt-wild");
      if (c) c.checked = navSearchOptions.matchCase;
      if (w) w.checked = navSearchOptions.wholeWord;
      if (r) r.checked = navSearchOptions.useWildcards;
    }

    loadPersistedNavPrefs();

    function outlineRuns() {
      return host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || null;
    }

    function withOutlineUndo(exec) {
      const runs = outlineRuns();
      if (runs?.withUndo) return runs.withUndo(exec);
      return exec();
    }

    function docOutlineItems(withDisclosure = false) {
      const editor = document.getElementById("doc-editor");
      if (!editor) return [];
      const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
      const allItems = [];
      let activeIndex = -1;
      for (const h of document.querySelectorAll(OUTLINE_CANDIDATE_SELECTOR)) {
        if (model?.isOutlineExcludedNode?.(h, editor, isExcludedDocNode)) continue;
        const level = model?.outlineLevelOf?.(h) || 0;
        if (level < 1 || !visibleHeadingLevels.has(Math.min(9, level))) continue;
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
            document.getElementById("doc-nav-top")?.classList.remove("active");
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
      const expandOnOpen = host.__CONSORSOFFICE_DOC_OPTIONS__?.a11yExpandHeadings?.() === true;
      for (let i = 0; i < allItems.length; i += 1) {
        const next = allItems[i + 1];
        if (next && next.level > allItems[i].level) {
          allItems[i].hasChildren = true;
          const node = allItems[i].node;
          if (expandOnOpen && !manuallyCollapsedHeadings.has(node)) {
            if (node?.dataset?.eoCollapsed === "true") delete node.dataset.eoCollapsed;
            collapsedHeadings.delete(node);
          } else if (node?.dataset?.eoCollapsed === "true") {
            collapsedHeadings.add(node);
          } else {
            collapsedHeadings.delete(node);
          }
          allItems[i].collapsed = collapsedHeadings.has(node);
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

    function isMetadataTrailingSection(el) {
      if (!el || el.nodeType !== 1) return false;
      if (isExcludedDocNode?.(el)) return true;
      if (el.id === "hwp-manuscript-preview") return true;
      const ds = el.dataset;
      return Boolean(ds && (ds.eoHf !== undefined || ds.eoNotes !== undefined || ds.eoComments !== undefined));
    }

    function sectionNodesOf(node) {
      if (!node) return [];
      const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
      const level = Math.max(1, model?.outlineLevelOf?.(node) || 1);
      const out = [node];
      let cur = nextElementOf(node);
      while (cur) {
        if (isMetadataTrailingSection(cur)) break;
        const curLevel = model?.outlineLevelOf?.(cur) || 0;
        if (curLevel > 0 && curLevel <= level) break;
        out.push(cur);
        cur = nextElementOf(cur);
      }
      return out;
    }

    function canDropHeading(sourceNode, targetNode) {
      if (!sourceNode || !targetNode || sourceNode === targetNode) return false;
      if (sourceNode.parentNode !== targetNode.parentNode) return false;
      return !sectionNodesOf(sourceNode).includes(targetNode);
    }

    const isReadingMode = () => Boolean(document.getElementById("app")?.dataset?.docReading);

    function reorderHeadingSection(sourceNode, targetNode, where) {
      if (isReadingMode()) return false;
      if (!canDropHeading(sourceNode, targetNode)) return false;
      const parent = sourceNode.parentNode;
      if (!parent) return false;
      const moving = sectionNodesOf(sourceNode);
      const anchor = where === "after"
        ? (sectionNodesOf(targetNode).at(-1)?.nextSibling ?? null)
        : targetNode;
      if (anchor === sourceNode || moving.includes(anchor)) return false;
      withOutlineUndo(() => {
        for (const el of moving) parent.insertBefore(el, anchor);
        return { changed: true };
      });
      activeDocHeading = sourceNode;
      renderOutline(outlineModule, outlineWordDoc);
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = "제목 이동 완료";
      return true;
    }

    function keyboardReorderHeading(at, delta) {
      if (!outlineWordDoc || isReadingMode()) return;
      const src = currentOutlineItems[at]?.node;
      const dest = currentOutlineItems[at + delta]?.node;
      if (!src || !dest) return;
      if (!reorderHeadingSection(src, dest, delta > 0 ? "after" : "before")) return;
      const listEl = document.getElementById("outline-list");
      const nextIdx = currentOutlineItems.findIndex((item) => item.node === src);
      if (nextIdx >= 0) listEl?.querySelectorAll(".outline-item")?.[nextIdx]?.focus?.();
    }

    function renderOutline(mod, isWordDoc) {
      const outlineList = document.getElementById("outline-list");
      if (!outlineList) return [];
      const items = buildOutlineItems(mod, isWordDoc);
      currentOutlineItems = isWordDoc ? items : [];
      renderListbox(
        document,
        outlineList,
        items,
        isWordDoc
          ? {
            onToggleCollapse: toggleHeadingCollapse,
            onReorderHeading: reorderHeadingSection,
            canDropHeading,
            onKeyboardReorder: keyboardReorderHeading,
          }
          : undefined,
      );
      const topBtn = document.getElementById("doc-nav-top");
      if (topBtn) topBtn.hidden = !isWordDoc;
      return items;
    }

    function toggleHeadingCollapse(node) {
      if (!node) return;
      if (collapsedHeadings.has(node)) {
        collapsedHeadings.delete(node);
        manuallyCollapsedHeadings.delete(node);
        if (node.dataset) delete node.dataset.eoCollapsed;
      } else {
        collapsedHeadings.add(node);
        manuallyCollapsedHeadings.add(node);
        if (node.dataset) node.dataset.eoCollapsed = "true";
      }
      const outlineList = document.getElementById("outline-list");
      if (!outlineList) return;
      const items = renderOutline(outlineModule, outlineWordDoc);
      const idx = items.findIndex((item) => item.node === node);
      if (idx >= 0) {
        outlineList.querySelectorAll(".outline-item")[idx]?.querySelector?.(".outline-disclosure")?.focus?.();
      }
    }

    function goToTop() {
      const editor = document.getElementById("doc-editor");
      activeDocHeading = null;
      editor?.scrollIntoView?.({ behavior: "smooth", block: "start" });
      const listEl = document.getElementById("outline-list");
      for (const row of listEl?.querySelectorAll(".outline-item") || []) {
        row.classList.remove("active");
        row.setAttribute("aria-selected", "false");
        row.tabIndex = -1;
      }
      document.getElementById("doc-nav-top")?.classList.add("active");
      editor?.focus?.();
    }

    const CARRIED_HEADING_STYLE_PROPS = [
      "paddingLeft", "paddingRight", "textIndent", "marginTop", "marginBottom", "lineHeight",
      "textAlign", "textAlignLast", "fontWeight", "fontStyle", "textDecoration", "fontSize",
      "fontFamily", "color", "backgroundColor",
    ];

    function retagHeading(el, tag) {
      const next = document.createElement(tag);
      for (const prop of CARRIED_HEADING_STYLE_PROPS) {
        if (el.style?.[prop]) next.style[prop] = el.style[prop];
      }
      for (const key of Object.keys(el.dataset || {})) next.dataset[key] = el.dataset[key];
      for (const attr of ["class", "id", "lang", "dir"]) {
        const value = el.getAttribute?.(attr);
        if (value) next.setAttribute(attr, value);
      }
      while (el.firstChild) next.appendChild(el.firstChild);
      el.parentNode?.insertBefore(next, el);
      el.parentNode?.removeChild(el);
      return next;
    }

    function setHeadingLevel(node, level) {
      let el = node;
      if (level <= 6) {
        const tag = "h" + level;
        if (String(el.tagName || "").toLowerCase() !== tag) el = retagHeading(el, tag);
        delete el.dataset.eoOutline;
      } else {
        el.dataset.eoOutline = String(level);
      }
      return el;
    }

    function changeHeadingLevel(node, delta) {
      const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
      const current = Math.max(1, Math.min(9, model?.outlineLevelOf?.(node) || 1));
      const next = Math.max(1, Math.min(9, current + delta));
      if (next === current) return;
      let updated = null;
      withOutlineUndo(() => {
        updated = setHeadingLevel(node, next);
        return { changed: true };
      });
      if (activeDocHeading === node) activeDocHeading = updated;
      renderOutline(outlineModule, outlineWordDoc);
      updated?.scrollIntoView?.({ block: "nearest" });
    }

    function insertHeadingRelative(node, where, level, text) {
      const editor = document.getElementById("doc-editor");
      if (!editor || !node?.parentNode) return;
      const tag = level <= 6 ? "h" + level : "h6";
      let created = null;
      withOutlineUndo(() => {
        const el = document.createElement(tag);
        if (level > 6) el.dataset.eoOutline = String(level);
        el.textContent = text;
        const ref = where === "before" ? node : node.nextSibling;
        node.parentNode.insertBefore(el, ref);
        created = el;
        return { changed: true };
      });
      if (!created) return;
      activeDocHeading = created;
      renderOutline(outlineModule, outlineWordDoc);
      const textNode = created.firstChild;
      if (textNode?.nodeType === 3) {
        outlineRuns()?.setSelection?.({
          startContainer: textNode,
          startOffset: 0,
          endContainer: textNode,
          endOffset: textNode.data.length,
          collapsed: false,
        });
      }
      editor.focus?.();
    }

    function deleteHeading(node) {
      if (!node?.parentNode) return;
      withOutlineUndo(() => {
        node.parentNode.removeChild(node);
        return { changed: true };
      });
      if (activeDocHeading === node) activeDocHeading = null;
      renderOutline(outlineModule, outlineWordDoc);
    }

    function nextElementOf(el) {
      if (el.nextElementSibling !== undefined) return el.nextElementSibling;
      let cur = el.nextSibling;
      while (cur && cur.nodeType !== 1) cur = cur.nextSibling;
      return cur;
    }

    function selectHeadingAndContent(node) {
      const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
      const level = Math.max(1, model?.outlineLevelOf?.(node) || 1);
      let last = node;
      let cur = nextElementOf(node);
      while (cur) {
        const curLevel = model?.outlineLevelOf?.(cur) || 0;
        if (curLevel > 0 && curLevel <= level) break;
        last = cur;
        cur = nextElementOf(cur);
      }
      const parent = last.parentNode;
      if (!parent) return;
      const endOffset = Array.from(parent.childNodes).indexOf(last) + 1;
      outlineRuns()?.setSelection?.({
        startContainer: node,
        startOffset: 0,
        endContainer: parent,
        endOffset,
        collapsed: false,
      });
      document.getElementById("doc-editor")?.focus?.();
    }

    function expandAllHeadings() {
      collapsedHeadings = new WeakSet();
      for (const item of docOutlineItems(false)) {
        if (item.node?.dataset) delete item.node.dataset.eoCollapsed;
      }
      renderOutline(outlineModule, outlineWordDoc);
    }

    function collapseAllHeadings() {
      collapsedHeadings = new WeakSet();
      const all = docOutlineItems(false);
      for (let i = 0; i < all.length - 1; i += 1) {
        if (all[i + 1].level > all[i].level) {
          collapsedHeadings.add(all[i].node);
          if (all[i].node?.dataset) all[i].node.dataset.eoCollapsed = "true";
        }
      }
      renderOutline(outlineModule, outlineWordDoc);
    }

    function appendNavMenuItem(menu, spec) {
      if (spec.sep) {
        const sep = document.createElement("div");
        sep.className = "md-sep";
        menu.appendChild(sep);
        return;
      }
      const row = document.createElement("div");
      row.className = "md-item";
      row.setAttribute("role", "menuitem");
      row.tabIndex = -1;
      if (spec.disabled) row.setAttribute("aria-disabled", "true");
      const label = document.createElement("span");
      label.className = "md-label";
      label.textContent = spec.label;
      row.appendChild(label);
      if (spec.shortcut) {
        const shortcut = document.createElement("span");
        shortcut.className = "md-shortcut";
        shortcut.textContent = spec.shortcut;
        row.appendChild(shortcut);
      }
      row.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      row.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        if (row.getAttribute("aria-disabled") === "true") return;
        closeNavMenu(false);
        spec.run?.();
      });
      menu.appendChild(row);
    }

    function appendNavSubmenu(menu, spec) {
      const sub = document.createElement("div");
      sub.className = "md-sub";
      sub.setAttribute("role", "menuitem");
      sub.setAttribute("aria-haspopup", "menu");
      sub.tabIndex = -1;
      const label = document.createElement("span");
      label.className = "md-label";
      label.textContent = spec.label;
      const arrow = document.createElement("span");
      arrow.className = "md-arrow md-caret";
      arrow.dataset.icon = "chevron-right";
      const panel = document.createElement("div");
      panel.className = "md-sub-panel menu-dropdown md-submenu";
      panel.setAttribute("role", "menu");
      panel.setAttribute("aria-label", spec.label);
      for (const child of spec.items) {
        const row = document.createElement("div");
        row.className = "md-item";
        row.setAttribute("role", "menuitemcheckbox");
        row.setAttribute("aria-checked", child.checked ? "true" : "false");
        row.tabIndex = -1;
        const childLabel = document.createElement("span");
        childLabel.className = "md-label";
        childLabel.textContent = child.label;
        row.appendChild(childLabel);
        row.addEventListener("mousedown", (ev) => ev.preventDefault?.());
        row.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          child.run?.();
          closeNavMenu(false);
        });
        panel.appendChild(row);
      }
      sub.appendChild(label);
      sub.appendChild(arrow);
      sub.appendChild(panel);
      sub.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      sub.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        const opening = sub.dataset.opening !== "1";
        sub.dataset.opening = opening ? "1" : "0";
        sub.classList.toggle("open", opening);
      });
      menu.classList.add("eo-ctx-has-sub");
      menu.appendChild(sub);
    }

    function closeNavMenu(refocus) {
      const menu = document.getElementById("doc-nav-menu");
      if (!menu || menu.hidden) return;
      menu.hidden = true;
      if (refocus) document.getElementById("doc-editor")?.focus?.();
    }

    function placeNavMenu(menu, x, y) {
      menu.style.left = "0px";
      menu.style.top = "0px";
      const width = menu.offsetWidth || 200;
      const height = menu.offsetHeight || 240;
      const viewportWidth = host.innerWidth || document.documentElement?.clientWidth || 1024;
      const viewportHeight = host.innerHeight || document.documentElement?.clientHeight || 768;
      menu.style.left = Math.max(0, Math.min(x, viewportWidth - width - 2)) + "px";
      menu.style.top = Math.max(0, Math.min(y, viewportHeight - height - 2)) + "px";
    }

    function openNavMenu(ev, node) {
      const menu = document.getElementById("doc-nav-menu");
      if (!menu) return;
      const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
      const level = Math.max(1, Math.min(9, model?.outlineLevelOf?.(node) || 1));
      const readOnly = isReadingMode();
      menu.replaceChildren();
      appendNavMenuItem(menu, { label: "수준 올리기(M)", disabled: readOnly || level <= 1, run: () => changeHeadingLevel(node, -1) });
      appendNavMenuItem(menu, { label: "수준 내리기(T)", disabled: readOnly || level >= 9, run: () => changeHeadingLevel(node, 1) });
      appendNavMenuItem(menu, { sep: true });
      appendNavMenuItem(menu, { label: "앞에 새 제목 삽입(B)", disabled: readOnly, run: () => insertHeadingRelative(node, "before", level, "새 제목") });
      appendNavMenuItem(menu, { label: "뒤에 새 제목 삽입(A)", disabled: readOnly, run: () => insertHeadingRelative(node, "after", level, "새 제목") });
      appendNavMenuItem(menu, { label: "새 부제(U)", disabled: readOnly, run: () => insertHeadingRelative(node, "after", Math.min(9, level + 1), "새 부제") });
      appendNavMenuItem(menu, { label: "삭제(D)", disabled: readOnly, run: () => deleteHeading(node) });
      appendNavMenuItem(menu, { label: "제목 및 내용 선택(S)", run: () => selectHeadingAndContent(node) });
      appendNavMenuItem(menu, { label: "제목 및 내용 인쇄(P)", run: () => Promise.resolve(host.__CONSORSOFFICE_OFFICE_PRINT__?.print?.()).catch(() => {}) });
      appendNavMenuItem(menu, { sep: true });
      appendNavMenuItem(menu, { label: "모두 확장(E)", run: expandAllHeadings });
      appendNavMenuItem(menu, { label: "모두 축소(C)", run: collapseAllHeadings });
      appendNavSubmenu(menu, {
        label: "제목 수준 표시(H)",
        items: Array.from({ length: 9 }, (_, idx) => {
          const level = idx + 1;
          return {
            label: String(level),
            checked: visibleHeadingLevels.has(level),
            run: () => {
              if (visibleHeadingLevels.has(level)) {
                if (visibleHeadingLevels.size > 1) visibleHeadingLevels.delete(level);
              } else visibleHeadingLevels.add(level);
              saveVisibleHeadingLevels();
              renderOutline(outlineModule, outlineWordDoc);
              const panel = document.querySelector("#doc-nav-menu .md-sub-panel");
              if (panel) {
                const items = Array.from(panel.querySelectorAll(".md-item"));
                items.forEach((item, i) => {
                  const lv = i + 1;
                  item.setAttribute("aria-checked", visibleHeadingLevels.has(lv) ? "true" : "false");
                });
              }
            },
          };
        }),
      });
      menu.hidden = false;
      placeNavMenu(menu, ev.clientX ?? 0, ev.clientY ?? 0);
      menu.querySelector('.md-item:not([aria-disabled="true"])')?.focus?.();
      ev.preventDefault?.();
      ev.stopPropagation?.();
    }

    function onNavMenuKeydown(ev) {
      const menu = document.getElementById("doc-nav-menu");
      if (!menu || menu.hidden) return;
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        closeNavMenu(true);
        return;
      }
      const panel = ev.target?.closest?.(".md-sub-panel");
      const rows = panel
        ? Array.from(panel.querySelectorAll('.md-item:not([aria-disabled="true"])'))
        : Array.from(menu.querySelectorAll(':scope > .md-item:not([aria-disabled="true"]), :scope > .md-sub'));
      if (rows.length === 0) return;
      const at = rows.indexOf(ev.target);
      const sub = !panel && ev.target?.classList?.contains("md-sub") ? ev.target : null;
      if (ev.key === "ArrowLeft" && panel) {
        const owner = panel.closest(".md-sub");
        owner?.classList.remove("open");
        owner?.setAttribute("data-opening", "0");
        ev.preventDefault?.();
        owner?.focus?.();
        return;
      }
      if (ev.key === "ArrowRight" && sub) {
        const childPanel = sub.querySelector(".md-sub-panel");
        sub.classList.add("open");
        sub.dataset.opening = "1";
        ev.preventDefault?.();
        childPanel?.querySelector(".md-item")?.focus?.();
        return;
      }
      if ((ev.key === "Enter" || ev.key === " ") && sub) {
        ev.preventDefault?.();
        sub.click?.();
        return;
      }
      let next = null;
      if (ev.key === "ArrowDown") next = rows[(at + 1 + rows.length) % rows.length];
      else if (ev.key === "ArrowUp") next = rows[(at - 1 + rows.length) % rows.length];
      else if (ev.key === "Home") next = rows[0];
      else if (ev.key === "End") next = rows.at(-1);
      else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault?.();
        ev.target.click?.();
        return;
      } else return;
      ev.preventDefault?.();
      next?.focus?.();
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
          const pageNum = typeof node?.page === "number" && Number.isFinite(node.page) && node.page > 0 ? Math.trunc(node.page) : 0;
          return {
            label: "  ".repeat(level - 1) + title,
            action: () => {
              if (pageNum > 0) host.__CONSORSOFFICE_MODULE_FIND_HOOKS__?.goToPdfPage?.(pageNum);
              const target = host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.getActivePaneElement?.() || document.getElementById("pdf-page-card");
              target?.focus?.();
            },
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

    function updateSearchNavButtons() {
      const disabled = searchItems.length === 0;
      const prev = document.getElementById("doc-nav-search-prev");
      const next = document.getElementById("doc-nav-search-next");
      if (prev) prev.disabled = disabled;
      if (next) next.disabled = disabled;
    }

    function markSearchRow(listEl, index) {
      const rows = Array.from(listEl?.querySelectorAll(".outline-item") || []);
      for (let i = 0; i < rows.length; i += 1) {
        const on = i === index;
        rows[i].classList.toggle("active", on);
        rows[i].setAttribute("aria-selected", on ? "true" : "false");
        rows[i].tabIndex = on ? 0 : -1;
      }
    }

    function pickSearchResult(index) {
      if (searchItems.length === 0) return;
      const length = searchItems.length;
      const next = ((index % length) + length) % length;
      searchIndex = next;
      const listEl = document.getElementById("doc-nav-search-list");
      if (listEl) markSearchRow(listEl, next);
      searchItems[next]?.action?.();
    }

    function closeSearchOptionsMenu(refocus) {
      const menu = document.getElementById("doc-nav-search-options-menu");
      const btn = document.getElementById("doc-nav-search-btn");
      if (btn) btn.setAttribute("aria-expanded", "false");
      if (!menu || menu.hidden) return;
      menu.hidden = true;
      if (refocus) btn?.focus?.();
    }

    function runObjectSearch(spec) {
      const editor = document.getElementById("doc-editor");
      const countEl = document.getElementById("doc-nav-search-count");
      const listEl = document.getElementById("doc-nav-search-list");
      if (!editor || !listEl) return;
      activeNavTab = "results";
      applyNavTab("results", false);
      const found = [];
      let truncated = false;
      for (const el of editor.querySelectorAll(spec.selector)) {
        if (isExcludedDocNode?.(el) || el.closest?.(".doc-warp-layer")) continue;
        if (found.length >= MAX_NAV_MATCHES) {
          truncated = true;
          break;
        }
        found.push(el);
      }
      if (countEl) {
        countEl.textContent = truncated
          ? `${spec.shortLabel}: ${found.length}+개 결과`
          : `${spec.shortLabel}: ${found.length}개 결과`;
      }
      searchItems = found.map((el, idx) => {
        const preview = String(el.getAttribute?.("alt") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 36);
        return {
          label: preview ? `${spec.shortLabel} ${idx + 1}: ${preview}` : `${spec.shortLabel} ${idx + 1}`,
          action: () => {
            searchIndex = idx;
            el.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
            el.focus?.();
          },
          active: idx === 0,
        };
      });
      searchIndex = searchItems.length > 0 ? 0 : -1;
      renderListbox(document, listEl, searchItems);
      updateSearchNavButtons();
    }

    function triggerStudioCmd(cmd) {
      const item = document.querySelector(`[data-studio-menu-cmd="${cmd}"]`);
      if (item) item.click?.();
    }

    function openSearchOptionsMenu() {
      const menu = document.getElementById("doc-nav-search-options-menu");
      const btn = document.getElementById("doc-nav-search-btn");
      if (!menu || !btn) return;
      closeNavMenu(false);
      menu.replaceChildren();
      const appendOpt = (spec) => {
        if (spec.sep) {
          const sep = document.createElement("div");
          sep.className = "md-sep";
          menu.appendChild(sep);
          return;
        }
        const row = document.createElement("div");
        row.className = "md-item";
        row.setAttribute("role", "menuitem");
        row.tabIndex = -1;
        if (spec.disabled) row.setAttribute("aria-disabled", "true");
        const label = document.createElement("span");
        label.className = "md-label";
        label.textContent = spec.label;
        row.appendChild(label);
        row.addEventListener("mousedown", (ev) => ev.preventDefault?.());
        row.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          if (row.getAttribute("aria-disabled") === "true") return;
          closeSearchOptionsMenu(false);
          spec.run?.();
        });
        menu.appendChild(row);
      };
      appendOpt({
        label: "옵션(O)…",
        run: () => {
          const panel = document.getElementById("doc-nav-search-opts-panel");
          if (!panel) return;
          panel.hidden = !panel.hidden;
          syncSearchOptionCheckboxes();
          if (!panel.hidden) document.getElementById("doc-nav-opt-case")?.focus?.();
        },
      });
      appendOpt({ label: "고급 찾기(F)…", run: () => triggerStudioCmd("find") });
      appendOpt({ label: "바꾸기(R)…", disabled: isReadingMode(), run: () => triggerStudioCmd("replace") });
      appendOpt({
        label: "이동(G)…",
        run: () => {
          const gotoItem = document.querySelector('[data-studio-menu-cmd="goto-page"]');
          if (gotoItem) gotoItem.click?.();
          else selectNavTab("pages");
        },
      });
      appendOpt({ sep: true });
      for (const spec of OBJECT_SEARCH_SPECS) {
        appendOpt({ label: spec.label, run: () => runObjectSearch(spec) });
      }
      menu.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      const rect = btn.getBoundingClientRect?.();
      placeNavMenu(menu, rect ? Math.round(rect.left) : 40, rect ? Math.round(rect.bottom + 2) : 80);
      menu.querySelector(".md-item")?.focus?.();
    }

    function onSearchOptionsMenuKeydown(ev) {
      const menu = document.getElementById("doc-nav-search-options-menu");
      if (!menu || menu.hidden) return;
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        closeSearchOptionsMenu(true);
        return;
      }
      const rows = Array.from(menu.querySelectorAll(":scope > .md-item"));
      if (rows.length === 0) return;
      const at = rows.indexOf(ev.target);
      let next = null;
      if (ev.key === "ArrowDown") next = rows[(at + 1 + rows.length) % rows.length];
      else if (ev.key === "ArrowUp") next = rows[(at - 1 + rows.length) % rows.length];
      else if (ev.key === "Home") next = rows[0];
      else if (ev.key === "End") next = rows.at(-1);
      else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault?.();
        ev.target.click?.();
        return;
      } else return;
      ev.preventDefault?.();
      next?.focus?.();
    }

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
        searchItems = [];
        searchIndex = -1;
        updateSearchNavButtons();
        return;
      }
      const { matches, truncated } = searchDocMatches(editor, q, isExcludedDocNode, navSearchOptions);
      if (countEl) countEl.textContent = truncated ? `${matches.length}+개 결과` : `${matches.length}개 결과`;
      searchItems = matches.map((m, idx) => ({
        label: m.snippet,
        action: () => {
          searchIndex = idx;
          selectMatch(document, m);
        },
        active: idx === 0,
      }));
      searchIndex = searchItems.length > 0 ? 0 : -1;
      renderListbox(document, listEl, searchItems);
      updateSearchNavButtons();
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
      searchItems = [];
      searchIndex = -1;
      updateSearchNavButtons();
    }

    function resetOutlineState() {
      activeDocHeading = null;
      collapsedHeadings = new WeakSet();
      visibleHeadingLevels.clear();
      for (let level = 1; level <= 9; level += 1) visibleHeadingLevels.add(level);
      activeNavTab = "headings";
      outlineModule = null;
      outlineWordDoc = null;
      closeSearchOptionsMenu(false);
      const optsPanel = document.getElementById("doc-nav-search-opts-panel");
      if (optsPanel) optsPanel.hidden = true;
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
      input?.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault?.();
        runDocSearch();
      });
      document.getElementById("doc-nav-search-btn")?.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        const q = String(document.getElementById("doc-nav-search-input")?.value || "").trim();
        if (q) runDocSearch();
        const optMenu = document.getElementById("doc-nav-search-options-menu");
        if (optMenu && !optMenu.hidden) closeSearchOptionsMenu(false);
        else openSearchOptionsMenu();
      });
      for (const [id, key] of [
        ["doc-nav-opt-case", "matchCase"],
        ["doc-nav-opt-word", "wholeWord"],
        ["doc-nav-opt-wild", "useWildcards"],
      ]) {
        document.getElementById(id)?.addEventListener("change", (ev) => {
          navSearchOptions[key] = Boolean(ev.target.checked);
          saveNavSearchOptions();
          if (String(document.getElementById("doc-nav-search-input")?.value || "").trim()) runDocSearch();
        });
      }
      syncSearchOptionCheckboxes();
      document.getElementById("doc-nav-search-prev")?.addEventListener("click", () => pickSearchResult(searchIndex - 1));
      document.getElementById("doc-nav-search-next")?.addEventListener("click", () => pickSearchResult(searchIndex + 1));
      document.getElementById("doc-nav-top")?.addEventListener("click", goToTop);
      document.getElementById("btn-outline-ok")?.addEventListener("click", () => {
        closeSearchOptionsMenu(false);
        document.getElementById("outline-dialog")?.close?.();
      });
      const outlineList = document.getElementById("outline-list");
      outlineList?.addEventListener("contextmenu", (ev) => {
        if (!outlineWordDoc) return;
        const row = ev.target?.closest?.(".outline-item");
        if (!row) return;
        const rows = Array.from(outlineList.querySelectorAll(".outline-item"));
        const item = currentOutlineItems[rows.indexOf(row)];
        if (!item?.node) return;
        closeSearchOptionsMenu(false);
        openNavMenu(ev, item.node);
      });
      const menu = document.getElementById("doc-nav-menu");
      if (menu && !menu.dataset.keysBound) {
        menu.dataset.keysBound = "true";
        menu.addEventListener("keydown", onNavMenuKeydown);
      }
      const optMenu = document.getElementById("doc-nav-search-options-menu");
      if (optMenu && !optMenu.dataset.keysBound) {
        optMenu.dataset.keysBound = "true";
        optMenu.addEventListener("keydown", onSearchOptionsMenuKeydown);
      }
      if (!navMenuDismissBound) {
        navMenuDismissBound = true;
        document.addEventListener("eo-doc-options-change", () => {
          if (host.__CONSORSOFFICE_DOC_OPTIONS__?.a11yExpandHeadings?.() !== true) return;
          collapsedHeadings = new WeakSet();
          manuallyCollapsedHeadings = new WeakSet();
          if (outlineWordDoc) renderOutline(outlineModule, outlineWordDoc);
        });
        document.addEventListener("mousedown", (ev) => {
          const current = document.getElementById("doc-nav-menu");
          if (current && !current.hidden && !current.contains?.(ev.target)) closeNavMenu(false);
          const opt = document.getElementById("doc-nav-search-options-menu");
          const btn = document.getElementById("doc-nav-search-btn");
          if (opt && !opt.hidden && !opt.contains?.(ev.target) && !btn?.contains?.(ev.target)) closeSearchOptionsMenu(false);
        }, true);
        document.addEventListener("keydown", (ev) => {
          if (ev.key !== "Escape") return;
          const opt = document.getElementById("doc-nav-search-options-menu");
          if (opt && !opt.hidden) {
            ev.preventDefault?.();
            ev.stopPropagation?.();
            closeSearchOptionsMenu(true);
            return;
          }
          const current = document.getElementById("doc-nav-menu");
          if (!current || current.hidden) return;
          ev.preventDefault?.();
          ev.stopPropagation?.();
          closeNavMenu(true);
        }, true);
      }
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
        manuallyCollapsedHeadings = new WeakSet();
        resetDocSearchState();
        activeNavTab = "headings";
      }
      dialog?.classList.toggle("doc-outline", isWordDoc);
      if (tabs) tabs.hidden = !isWordDoc;
      if (searchRow) searchRow.hidden = !isWordDoc;
      const optsPanel = document.getElementById("doc-nav-search-opts-panel");
      if (optsPanel && !isWordDoc) optsPanel.hidden = true;
      if (!isWordDoc) closeSearchOptionsMenu(false);
      if (title) title.textContent = isWordDoc ? "탐색" : "문서 개요";
      dialog?.setAttribute("aria-label", isWordDoc ? "탐색" : "문서 개요");
      applyNavTab(isWordDoc ? activeNavTab : "headings", false);
      renderOutline(mod, isWordDoc);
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
