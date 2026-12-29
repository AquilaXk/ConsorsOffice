(function (host) {
  "use strict";

  // DOC 창 나누기 동일 문서 상하 분할 컨트롤러 (PD-1128).
  // Renders two vertically stacked, independently scrollable panes over the same DOC document,
  // separated by a draggable horizontal splitter bar (double-click or edge drag or toggle command
  // dismisses the split). Canonical document state always lives in `#doc-editor` (top pane);
  // `#doc-editor-split` (bottom pane) is a live bidirectional editable mirror with O(depth)
  // structural path mapping for selection, cursor, formatting, clipboard, undo/redo, and protection.

  const DEFAULT_RATIO = 50;
  const MIN_RATIO = 15;
  const MAX_RATIO = 85;
  const DISMISS_LOW = 6;
  const DISMISS_HIGH = 94;
  const KEY_STEP = 5;
  const MIRROR_DATA_ATTRS = Object.freeze([
    "data-show-para-marks",
    "data-show-ctrl-marks",
    "data-paper-size",
    "data-eo-protection",
    "data-eo-highlight-exceptions",
    "data-eo-doc-flavor",
    "data-eo-hyphenation",
    "data-eo-watermark-text",
    "data-eo-watermark-layout",
    "data-eo-watermark-translucent",
    "data-eo-text-direction",
    "data-eo-mixed-text-direction",
    "data-eo-doc-grid-lines",
    "data-eo-doc-grid-kind",
    "data-eo-drawing-grid-display",
    "data-eo-drawing-grid-use-margins",
    "data-eo-vertical-align",
    "data-eo-suppress-endnotes",
  ]);

  function clamp(value, lo, hi) {
    return Math.max(lo, Math.min(hi, value));
  }

  function isNonContentChild(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.id === "hwp-manuscript-preview") return true;
    if (node.classList?.contains?.("doc-page-layer")) return true;
    return node.dataset?.eoSplitNoncontent === "1";
  }

  function contentChildren(root) {
    if (!root) return [];
    const out = [];
    for (const child of root.childNodes || []) {
      if (!isNonContentChild(child)) out.push(child);
    }
    return out;
  }

  function stripDuplicateIds(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.hasAttribute?.("id")) node.removeAttribute("id");
    for (const child of node.children || []) stripDuplicateIds(child);
  }

  function cloneForMirror(node) {
    const clone = node.cloneNode(true);
    stripDuplicateIds(clone);
    return clone;
  }

  function attrsMatch(a, b) {
    const listA = Array.from(a.attributes || []).filter((at) => at.name !== "id" && at.name !== "data-eo-split-noncontent");
    const listB = Array.from(b.attributes || []).filter((at) => at.name !== "id" && at.name !== "data-eo-split-noncontent");
    if (listA.length !== listB.length) return false;
    for (const at of listA) {
      if (b.getAttribute?.(at.name) !== at.value) return false;
    }
    return true;
  }

  function nodesEqual(a, b) {
    if (a === b) return true;
    if (!a || !b || a.nodeType !== b.nodeType) return false;
    if (a.nodeType === 3) return a.nodeValue === b.nodeValue;
    if (a.nodeType !== 1) return a.nodeValue === b.nodeValue;
    if (a.tagName !== b.tagName) return false;
    if (!attrsMatch(a, b)) return false;
    const ca = a.childNodes || [];
    const cb = b.childNodes || [];
    if (ca.length !== cb.length) return false;
    for (let i = 0; i < ca.length; i += 1) {
      if (!nodesEqual(ca[i], cb[i])) return false;
    }
    return true;
  }

  // O(depth) structural path relative to a doc root, skipping non-content overlays.
  function pathOfPoint(root, node, offset) {
    if (!root || !node) return null;
    if (node === root) {
      const children = Array.from(root.childNodes || []);
      let contentIdx = 0;
      const limit = Math.min(Math.max(0, offset), children.length);
      for (let i = 0; i < limit; i += 1) {
        if (!isNonContentChild(children[i])) contentIdx += 1;
      }
      return { atRoot: true, topIndex: contentIdx, indices: [], offset: 0 };
    }
    if (!root.contains?.(node)) return null;
    const indices = [];
    let cur = node;
    while (cur && cur.parentNode && cur.parentNode !== root) {
      const parent = cur.parentNode;
      const siblings = Array.from(parent.childNodes || []);
      const idx = siblings.indexOf(cur);
      if (idx < 0) return null;
      indices.push(idx);
      cur = parent;
    }
    if (!cur || cur.parentNode !== root || isNonContentChild(cur)) return null;
    const topIndex = contentChildren(root).indexOf(cur);
    if (topIndex < 0) return null;
    indices.reverse();
    return { atRoot: false, topIndex, indices, offset: Math.max(0, Number(offset) || 0) };
  }

  function pointFromPath(root, path) {
    if (!root || !path) return null;
    const tops = contentChildren(root);
    if (path.atRoot) {
      const clampedTop = Math.min(path.topIndex, tops.length);
      if (clampedTop >= tops.length) return { node: root, offset: (root.childNodes || []).length };
      const all = Array.from(root.childNodes || []);
      return { node: root, offset: Math.max(0, all.indexOf(tops[clampedTop])) };
    }
    if (tops.length === 0) return { node: root, offset: 0 };
    let cur = tops[Math.min(path.topIndex, tops.length - 1)];
    for (const idx of path.indices) {
      const kids = cur.childNodes || [];
      if (kids.length === 0) break;
      cur = kids[Math.min(idx, kids.length - 1)];
    }
    const maxOff = cur.nodeType === 3 ? String(cur.nodeValue ?? cur.data ?? "").length : (cur.childNodes || []).length;
    return { node: cur, offset: clamp(path.offset, 0, maxOff) };
  }

  function mapRangeBetween(range, fromRoot, toRoot) {
    if (!range || !fromRoot || !toRoot) return null;
    const sp = pathOfPoint(fromRoot, range.startContainer, range.startOffset);
    const ep = pathOfPoint(fromRoot, range.endContainer, range.endOffset);
    if (!sp || !ep) return null;
    const s = pointFromPath(toRoot, sp);
    const e = pointFromPath(toRoot, ep);
    if (!s || !e) return null;
    return {
      startContainer: s.node,
      startOffset: s.offset,
      endContainer: e.node,
      endOffset: e.offset,
      collapsed: s.node === e.node && s.offset === e.offset,
    };
  }

  function applyBrowserSelection(doc, range) {
    const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
    if (!sel || !doc || typeof doc.createRange !== "function" || !range) return false;
    try {
      const domRange = doc.createRange();
      domRange.setStart(range.startContainer, range.startOffset);
      domRange.setEnd(range.endContainer, range.endOffset);
      sel.removeAllRanges();
      sel.addRange(domRange);
      return true;
    } catch {
      return false;
    }
  }

  function diffCopyContent(srcRoot, dstRoot, cloneFn) {
    const srcKids = contentChildren(srcRoot);
    const dstKids = contentChildren(dstRoot);
    if (srcKids.length === dstKids.length) {
      let changed = false;
      for (let i = 0; i < srcKids.length; i += 1) {
        if (!nodesEqual(srcKids[i], dstKids[i])) {
          dstKids[i].replaceWith(cloneFn(srcKids[i]));
          changed = true;
        }
      }
      return changed;
    }
    for (const old of dstKids) old.remove();
    for (const src of srcKids) dstRoot.appendChild(cloneFn(src));
    return true;
  }

  function createDocWindowSplit(deps) {
    const doc = deps.document || host.document;
    const getActiveModule = deps.getActiveModule || (() => "DOC");
    const getDocRuns = deps.getDocRuns || (() => host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__);
    const feedback = (text) => deps.setStatusFeedback?.(text);

    let active = false;
    let ratio = DEFAULT_RATIO;
    let activePane = "top";
    let syncing = false;
    let syncOrigin = null;
    let bottomComposing = false;
    let topSyncScheduled = false;
    let topObserver = null;
    let pendingUndoPre = null;
    let lastBottomRange = null;

    const gridEl = () => doc?.querySelector?.(".doc-studio-grid") || null;
    const topPaneEl = () => doc?.querySelector?.(".doc-scroll-container") || null;
    const topEditorEl = () => doc?.getElementById?.("doc-editor") || null;
    const dividerEl = () => doc?.getElementById?.("doc-split-divider") || null;
    const bottomPaneEl = () => doc?.getElementById?.("doc-split-pane-bottom") || null;
    const bottomEditorEl = () => doc?.getElementById?.("doc-editor-split") || null;

    function isDocSplitAllowed() {
      if (getActiveModule() !== "DOC") return false;
      const app = doc?.getElementById?.("app");
      if (app?.dataset?.docReading) return false;
      if (topEditorEl()?.dataset?.eoDocFlavor === "pages") return false;
      return true;
    }

    function applyRatioStyles() {
      const grid = gridEl();
      const divider = dividerEl();
      const rounded = Math.round(ratio * 10) / 10;
      const rest = Math.round((100 - rounded) * 10) / 10;
      if (grid) {
        grid.style?.setProperty?.("--doc-split-top", `${rounded}fr`);
        grid.style?.setProperty?.("--doc-split-bottom", `${rest}fr`);
      }
      if (divider) divider.setAttribute("aria-valuenow", String(Math.round(rounded)));
    }

    function setRatio(next) {
      const num = Number(next);
      if (!Number.isFinite(num)) return ratio;
      ratio = clamp(num, MIN_RATIO, MAX_RATIO);
      applyRatioStyles();
      return ratio;
    }

    function updatePaneMarker() {
      const grid = gridEl();
      if (grid) {
        if (active) grid.dataset.docSplitActive = activePane;
        else delete grid.dataset.docSplitActive;
      }
    }

    function syncControls() {
      if (!doc) return;
      const checked = active ? "true" : "false";
      for (const item of doc.querySelectorAll?.('.md-item[data-studio-menu-cmd="view-doc-split"]') || []) {
        item.setAttribute("aria-checked", checked);
      }
      for (const btn of doc.querySelectorAll?.('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="view-doc-split"]') || []) {
        btn.setAttribute("aria-pressed", checked);
        btn.classList?.toggle?.("active", active);
        const labelText = active ? "나누기\n제거" : "나누기";
        const ariaText = active ? "나누기 제거" : "나누기";
        btn.setAttribute("aria-label", ariaText);
        btn.title = active ? "나누기 제거 (Ctrl+Alt+S)" : "나누기 (Ctrl+Alt+S)";
        btn.classList?.toggle?.("eo-ribbon-btn-multiline", active);
        const lbl = btn.querySelector?.(".eo-ribbon-btn-label");
        if (lbl) lbl.textContent = labelText;
      }
    }

    function syncPageLayerToMirror(topEd, botEd) {
      const srcLayer = topEd.querySelector?.(":scope > .doc-page-layer") || null;
      const existingLayer = botEd.querySelector?.(":scope > .doc-page-layer") || null;
      if (!srcLayer) {
        existingLayer?.remove?.();
        return;
      }
      const nextLayer = cloneForMirror(srcLayer);
      nextLayer.dataset.eoSplitNoncontent = "1";
      nextLayer.setAttribute("aria-hidden", "true");
      nextLayer.setAttribute("contenteditable", "false");
      if (existingLayer) {
        if (!nodesEqual(existingLayer, nextLayer)) existingLayer.replaceWith(nextLayer);
      } else {
        botEd.prepend?.(nextLayer);
      }
    }

    function mirrorInlineStyles(topEd, botEd) {
      if (!topEd.style || !botEd.style) return;
      const topStyle = topEd.style;
      const botStyle = botEd.style;
      if (typeof topStyle.length === "number" && typeof topStyle.item === "function") {
        const seen = new Set();
        for (let i = 0; i < topStyle.length; i += 1) {
          const prop = topStyle.item(i);
          if (!prop) continue;
          seen.add(prop);
          const val = topStyle.getPropertyValue(prop);
          if (botStyle.getPropertyValue?.(prop) !== val) botStyle.setProperty?.(prop, val);
        }
        if (typeof botStyle.length === "number" && typeof botStyle.item === "function") {
          for (let i = botStyle.length - 1; i >= 0; i -= 1) {
            const prop = botStyle.item(i);
            if (prop && !seen.has(prop)) botStyle.removeProperty?.(prop);
          }
        }
        return;
      }
      // Fallback for synthetic DOM style objects without CSSStyleDeclaration.item().
      for (const prop of ["fontSize", "fontFamily", "columnCount", "backgroundColor", "padding", "width", "maxWidth", "minHeight"]) {
        if (topStyle[prop] !== undefined && botStyle[prop] !== topStyle[prop]) botStyle[prop] = topStyle[prop];
      }
    }

    function syncAttributesToMirror(topEd, botEd) {
      const cls = String(topEd.className || "editor-surface")
        .split(/\s+/)
        .filter((c) => c && c !== "doc-split-editor");
      cls.push("doc-split-editor");
      botEd.className = cls.join(" ");
      mirrorInlineStyles(topEd, botEd);
      const editable = topEd.getAttribute?.("contenteditable");
      if (editable !== null && editable !== undefined) botEd.setAttribute("contenteditable", editable);
      for (const attr of MIRROR_DATA_ATTRS) {
        const val = topEd.getAttribute?.(attr);
        if (val === null || val === undefined) botEd.removeAttribute?.(attr);
        else botEd.setAttribute?.(attr, val);
      }
    }

    function syncFromTop(options = {}) {
      if (!active || syncing) return false;
      const topEd = topEditorEl();
      const botEd = bottomEditorEl();
      const botPane = bottomPaneEl();
      if (!topEd || !botEd) return false;

      const prevScrollTop = botPane ? Number(botPane.scrollTop || 0) : 0;
      const prevScrollLeft = botPane ? Number(botPane.scrollLeft || 0) : 0;
      let restorePath = null;
      if (options.canonicalRange) {
        restorePath = {
          start: pathOfPoint(topEd, options.canonicalRange.startContainer, options.canonicalRange.startOffset),
          end: pathOfPoint(topEd, options.canonicalRange.endContainer, options.canonicalRange.endOffset),
        };
      } else if (activePane === "bottom" && doc.activeElement === botEd) {
        const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
        if (sel?.rangeCount > 0) {
          const live = sel.getRangeAt(0);
          if (botEd.contains?.(live.startContainer) && botEd.contains?.(live.endContainer)) {
            restorePath = {
              start: pathOfPoint(botEd, live.startContainer, live.startOffset),
              end: pathOfPoint(botEd, live.endContainer, live.endOffset),
            };
          }
        }
      }

      syncing = true;
      syncOrigin = "top";
      try {
        syncAttributesToMirror(topEd, botEd);
        diffCopyContent(topEd, botEd, cloneForMirror);
        syncPageLayerToMirror(topEd, botEd);
      } finally {
        syncing = false;
        syncOrigin = null;
      }

      if (botPane) {
        botPane.scrollTop = prevScrollTop;
        botPane.scrollLeft = prevScrollLeft;
      }
      if (restorePath?.start && restorePath?.end) {
        const s = pointFromPath(botEd, restorePath.start);
        const e = pointFromPath(botEd, restorePath.end);
        if (s && e) {
          const mapped = {
            startContainer: s.node,
            startOffset: s.offset,
            endContainer: e.node,
            endOffset: e.offset,
            collapsed: s.node === e.node && s.offset === e.offset,
          };
          lastBottomRange = mapped;
          if (activePane === "bottom") applyBrowserSelection(doc, mapped);
        }
      }
      return true;
    }

    function scheduleSyncFromTop() {
      if (!active || syncing || topSyncScheduled) return;
      topSyncScheduled = true;
      const run = () => {
        topSyncScheduled = false;
        if (active && !syncing) syncFromTop();
      };
      if (typeof host.queueMicrotask === "function") host.queueMicrotask(run);
      else run();
    }

    function syncFromBottom() {
      if (!active || syncing) return false;
      const topEd = topEditorEl();
      const botEd = bottomEditorEl();
      const topPane = topPaneEl();
      if (!topEd || !botEd) return false;

      const prevTopScroll = topPane ? Number(topPane.scrollTop || 0) : 0;
      const prevTopLeft = topPane ? Number(topPane.scrollLeft || 0) : 0;

      let bottomPath = null;
      const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
      if (sel?.rangeCount > 0) {
        const live = sel.getRangeAt(0);
        if (botEd.contains?.(live.startContainer) && botEd.contains?.(live.endContainer)) {
          bottomPath = {
            start: pathOfPoint(botEd, live.startContainer, live.startOffset),
            end: pathOfPoint(botEd, live.endContainer, live.endOffset),
          };
          lastBottomRange = {
            startContainer: live.startContainer,
            startOffset: live.startOffset,
            endContainer: live.endContainer,
            endOffset: live.endOffset,
            collapsed: Boolean(live.collapsed),
          };
        }
      }

      const pre = pendingUndoPre || (typeof deps.captureWorkspaceSnapshot === "function" ? deps.captureWorkspaceSnapshot(false) : null);
      pendingUndoPre = null;

      let changed = false;
      syncing = true;
      syncOrigin = "bottom";
      try {
        changed = diffCopyContent(botEd, topEd, (node) => node.cloneNode(true));
      } finally {
        syncing = false;
        syncOrigin = null;
      }

      if (topPane) {
        topPane.scrollTop = prevTopScroll;
        topPane.scrollLeft = prevTopLeft;
      }

      if (bottomPath?.start && bottomPath?.end) {
        const s = pointFromPath(topEd, bottomPath.start);
        const e = pointFromPath(topEd, bottomPath.end);
        if (s && e) {
          getDocRuns()?.setLastRange?.({
            startContainer: s.node,
            startOffset: s.offset,
            endContainer: e.node,
            endOffset: e.offset,
            collapsed: s.node === e.node && s.offset === e.offset,
          });
        }
      }

      if (changed) {
        if (typeof host.Event === "function") {
          topEd.dispatchEvent?.(new host.Event("input", { bubbles: true }));
        } else {
          topEd.dispatchEvent?.({ type: "input", bubbles: true });
        }
        deps.saveDocState?.();
        if (pre && typeof deps.commitDeferredUndoSnapshot === "function") {
          deps.commitDeferredUndoSnapshot(pre);
        }
      }
      getDocRuns()?.syncToolbar?.();
      return changed;
    }

    function syncBottomSelectionToCanonical() {
      if (!active) return null;
      const topEd = topEditorEl();
      const botEd = bottomEditorEl();
      if (!topEd || !botEd) return null;
      const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
      if (!sel || sel.rangeCount === 0) return null;
      const live = sel.getRangeAt(0);
      if (!botEd.contains?.(live.startContainer) || !botEd.contains?.(live.endContainer)) return null;
      activePane = "bottom";
      updatePaneMarker();
      lastBottomRange = {
        startContainer: live.startContainer,
        startOffset: live.startOffset,
        endContainer: live.endContainer,
        endOffset: live.endOffset,
        collapsed: Boolean(live.collapsed),
      };
      const mapped = mapRangeBetween(live, botEd, topEd);
      if (mapped) {
        getDocRuns()?.setLastRange?.(mapped);
        getDocRuns()?.syncToolbar?.();
      }
      return mapped;
    }

    function startObserver() {
      stopObserver();
      const topEd = topEditorEl();
      if (!topEd || typeof host.MutationObserver !== "function") return;
      topObserver = new host.MutationObserver((records) => {
        if (!active || syncing) return;
        const onlyPageLayer = records.every((rec) => {
          const t = rec.target;
          return t?.nodeType === 1 && (t.classList?.contains?.("doc-page-layer") || t.closest?.(".doc-page-layer"));
        });
        if (onlyPageLayer) {
          const botEd = bottomEditorEl();
          if (botEd) syncPageLayerToMirror(topEd, botEd);
          return;
        }
        scheduleSyncFromTop();
      });
      topObserver.observe(topEd, { childList: true, subtree: true, characterData: true, attributes: true });
    }

    function stopObserver() {
      topObserver?.disconnect?.();
      topObserver = null;
    }

    function open() {
      if (!isDocSplitAllowed()) return false;
      const grid = gridEl();
      const divider = dividerEl();
      const botPane = bottomPaneEl();
      const topPane = topPaneEl();
      const topEd = topEditorEl();
      const botEd = bottomEditorEl();
      if (!grid || !divider || !botPane || !topEd || !botEd) return false;
      if (active) return true;

      active = true;
      ratio = DEFAULT_RATIO;
      activePane = "top";
      grid.dataset.docSplit = "true";
      applyRatioStyles();
      updatePaneMarker();
      divider.hidden = false;
      botPane.hidden = false;
      syncFromTop();
      if (topPane) {
        botPane.scrollTop = Number(topPane.scrollTop || 0);
        botPane.scrollLeft = Number(topPane.scrollLeft || 0);
      }
      startObserver();
      syncControls();
      feedback("창 나누기 켜짐");
      return true;
    }

    function close(options = {}) {
      if (!active) return false;
      const grid = gridEl();
      const divider = dividerEl();
      const botPane = bottomPaneEl();
      const topEd = topEditorEl();
      const botEd = bottomEditorEl();

      // If the user was editing in the bottom pane, carry their canonical caret back to `#doc-editor`.
      let canonicalCaret = null;
      if (activePane === "bottom" && topEd && botEd && lastBottomRange) {
        canonicalCaret = mapRangeBetween(lastBottomRange, botEd, topEd);
      }

      active = false;
      pendingUndoPre = null;
      lastBottomRange = null;
      activePane = "top";
      stopObserver();
      if (grid) {
        delete grid.dataset.docSplit;
        delete grid.dataset.docSplitActive;
        grid.style?.removeProperty?.("--doc-split-top");
        grid.style?.removeProperty?.("--doc-split-bottom");
      }
      if (divider) divider.hidden = true;
      if (botPane) botPane.hidden = true;
      if (botEd) botEd.replaceChildren?.();
      syncControls();
      if (canonicalCaret && !options.silent) {
        getDocRuns()?.setLastRange?.(canonicalCaret);
        applyBrowserSelection(doc, canonicalCaret);
        topEd?.focus?.({ preventScroll: true });
      }
      if (!options.silent) feedback("창 나누기 해제됨");
      return true;
    }

    function toggle(force) {
      const want = force === undefined ? !active : Boolean(force);
      return want ? open() : close();
    }

    function focusPane(which) {
      if (!active) return false;
      const target = which === "bottom" ? bottomEditorEl() : topEditorEl();
      if (!target) return false;
      activePane = which === "bottom" ? "bottom" : "top";
      updatePaneMarker();
      target.focus?.({ preventScroll: true });
      return true;
    }

    function mapLiveRange(range) {
      if (!active || !range) return null;
      const topEd = topEditorEl();
      const botEd = bottomEditorEl();
      if (!topEd || !botEd) return null;
      if (!botEd.contains?.(range.startContainer) || !botEd.contains?.(range.endContainer)) return null;
      activePane = "bottom";
      updatePaneMarker();
      return mapRangeBetween(range, botEd, topEd);
    }

    function afterCanonicalMutate(updatedRange) {
      if (!active || syncing || syncOrigin === "bottom") return false;
      return syncFromTop({ canonicalRange: activePane === "bottom" ? updatedRange || null : null });
    }

    function installListeners() {
      if (!doc) return;
      const topEd = topEditorEl();
      const botEd = bottomEditorEl();
      const divider = dividerEl();

      // Track which pane owns focus/selection.
      topEd?.addEventListener?.("focus", () => {
        if (!active) return;
        activePane = "top";
        updatePaneMarker();
      });
      topEd?.addEventListener?.("input", () => {
        if (active && !syncing && syncOrigin !== "bottom") syncFromTop();
      });
      topEd?.addEventListener?.("eo-doc-mutated", () => {
        if (active && !syncing && syncOrigin !== "bottom") syncFromTop();
      });

      botEd?.addEventListener?.("focus", () => {
        if (!active) return;
        activePane = "bottom";
        updatePaneMarker();
        syncBottomSelectionToCanonical();
      });
      botEd?.addEventListener?.("mouseup", () => {
        if (active) syncBottomSelectionToCanonical();
      });
      botEd?.addEventListener?.("keyup", () => {
        if (active) syncBottomSelectionToCanonical();
      });
      botEd?.addEventListener?.("compositionstart", () => {
        bottomComposing = true;
      });
      botEd?.addEventListener?.("compositionend", () => {
        bottomComposing = false;
        if (active) syncFromBottom();
      });
      botEd?.addEventListener?.("beforeinput", (ev) => {
        if (!active) return;
        const review = host.__CONSORSOFFICE_DOC_REVIEW_PANE__;
        const mapped = mapLiveRange(
          host.getSelection?.()?.rangeCount > 0 ? host.getSelection().getRangeAt(0) : lastBottomRange
        );
        if (review?.guardEditing?.(doc, topEd, mapped?.startContainer)) {
          ev.preventDefault?.();
          return;
        }
        if (!pendingUndoPre && typeof deps.captureWorkspaceSnapshot === "function") {
          pendingUndoPre = deps.captureWorkspaceSnapshot(false);
        }
      });
      botEd?.addEventListener?.("input", () => {
        if (active && !bottomComposing) syncFromBottom();
      });
      botEd?.addEventListener?.("keydown", (ev) => {
        if (!active || ev.isComposing) return;
        const mod = Boolean(ev.ctrlKey || ev.metaKey);
        const key = String(ev.key || "").toLowerCase();
        if (mod && !ev.altKey && key === "b") {
          ev.preventDefault?.();
          syncBottomSelectionToCanonical();
          getDocRuns()?.toggle?.("bold");
          return;
        }
        if (mod && !ev.altKey && key === "i") {
          ev.preventDefault?.();
          syncBottomSelectionToCanonical();
          getDocRuns()?.toggle?.("italic");
          return;
        }
        if (mod && !ev.altKey && key === "u") {
          ev.preventDefault?.();
          syncBottomSelectionToCanonical();
          getDocRuns()?.toggle?.("underline");
          return;
        }
        if (mod && !ev.altKey && key === "z") {
          ev.preventDefault?.();
          if (ev.shiftKey) deps.runRedo?.();
          else deps.runUndo?.();
          return;
        }
        if (mod && !ev.altKey && !ev.shiftKey && key === "y") {
          ev.preventDefault?.();
          deps.runRedo?.();
          return;
        }
      });

      doc.addEventListener?.("selectionchange", () => {
        if (!active) return;
        const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
        if (!sel || sel.rangeCount === 0) return;
        const live = sel.getRangeAt(0);
        if (botEd?.contains?.(live.startContainer) && botEd?.contains?.(live.endContainer)) {
          syncBottomSelectionToCanonical();
        } else if (topEd?.contains?.(live.startContainer) && topEd?.contains?.(live.endContainer)) {
          activePane = "top";
          updatePaneMarker();
        }
      });

      doc.addEventListener?.("eo-doc-options-change", () => {
        if (active) syncFromTop();
      });

      // Divider drag, edge-drag dismiss, double-click dismiss, and keyboard resize.
      if (divider) {
        let dragging = false;
        let lastRawPct = DEFAULT_RATIO;
        let areaTop = 0;
        let areaHeight = 0;

        const screenBox = (el) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(el) ?? el?.getBoundingClientRect?.();

        const computePct = (clientY) => {
          if (areaHeight <= 0) return DEFAULT_RATIO;
          return ((clientY - areaTop) / areaHeight) * 100;
        };

        const onMove = (ev) => {
          if (!dragging) return;
          const pct = computePct(Number(ev.clientY));
          if (!Number.isFinite(pct)) return;
          lastRawPct = pct;
          setRatio(pct);
        };

        const endDrag = () => {
          if (!dragging) return;
          dragging = false;
          delete divider.dataset.dragging;
          doc.removeEventListener?.("pointermove", onMove, true);
          doc.removeEventListener?.("pointerup", endDrag, true);
          doc.removeEventListener?.("pointercancel", endDrag, true);
          doc.removeEventListener?.("mousemove", onMove, true);
          doc.removeEventListener?.("mouseup", endDrag, true);
          host.removeEventListener?.("pointerup", endDrag, true);
          host.removeEventListener?.("mouseup", endDrag, true);
          if (lastRawPct <= DISMISS_LOW || lastRawPct >= DISMISS_HIGH) close();
        };

        const startDrag = (ev) => {
          if (!active || dragging) return;
          if (typeof ev.button === "number" && ev.button !== 0) return;
          const topRect = screenBox(topPaneEl());
          const botRect = screenBox(bottomPaneEl());
          if (!topRect || !botRect) return;
          const span = Number(botRect.bottom) - Number(topRect.top);
          if (!Number.isFinite(span) || span <= 0) return;
          areaTop = Number(topRect.top);
          areaHeight = span;
          lastRawPct = ratio;
          dragging = true;
          divider.dataset.dragging = "true";
          ev.preventDefault?.();
          try {
            if (typeof ev.pointerId === "number") divider.setPointerCapture?.(ev.pointerId);
          } catch {
            // Synthetic or non-pointer event.
          }
          doc.addEventListener?.("pointermove", onMove, true);
          doc.addEventListener?.("pointerup", endDrag, true);
          doc.addEventListener?.("pointercancel", endDrag, true);
          doc.addEventListener?.("mousemove", onMove, true);
          doc.addEventListener?.("mouseup", endDrag, true);
          host.addEventListener?.("pointerup", endDrag, true);
          host.addEventListener?.("mouseup", endDrag, true);
        };

        divider.addEventListener?.("pointerdown", startDrag);
        divider.addEventListener?.("mousedown", startDrag);
        divider.addEventListener?.("dblclick", (ev) => {
          if (!active) return;
          ev.preventDefault?.();
          close();
        });
        divider.addEventListener?.("keydown", (ev) => {
          if (!active) return;
          const k = ev.key;
          if (k === "ArrowUp") { ev.preventDefault?.(); setRatio(ratio - KEY_STEP); }
          else if (k === "ArrowDown") { ev.preventDefault?.(); setRatio(ratio + KEY_STEP); }
          else if (k === "Home" || k === "End") { ev.preventDefault?.(); setRatio(DEFAULT_RATIO); }
          else if (k === "Enter" || k === "Delete" || k === "Backspace" || k === "Escape") { ev.preventDefault?.(); close(); }
        });
      }

      // Reference-app shortcuts: Ctrl+Alt+S toggles split, Alt+Shift+C removes split, F6 switches panes.
      doc.addEventListener?.("keydown", (ev) => {
        if (ev.isComposing || !isDocSplitAllowed()) return;
        const key = String(ev.key || "").toLowerCase();
        if (ev.ctrlKey && ev.altKey && !ev.metaKey && !ev.shiftKey && key === "s") {
          ev.preventDefault?.();
          toggle();
          return;
        }
        if (!active) return;
        if (ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && key === "c") {
          ev.preventDefault?.();
          close();
          return;
        }
        if (!ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey && ev.key === "F6") {
          ev.preventDefault?.();
          focusPane(activePane === "top" ? "bottom" : "top");
        }
      });
    }

    installListeners();

    return {
      isActive: () => active,
      toggle,
      open,
      close,
      ratio: () => ratio,
      setRatio,
      activePane: () => activePane,
      focusPane,
      isMirrorEditor: (node) => Boolean(node && bottomEditorEl()?.contains?.(node)),
      mapLiveRange,
      afterCanonicalMutate,
      syncFromTop,
      syncFromBottom,
      syncControls,
      pathOfPoint,
      pointFromPath,
    };
  }

  host.__CONSORSOFFICE_DOC_DOM_DIFF__ = Object.freeze({
    isNonContentChild,
    contentChildren,
    nodesEqual,
    pathOfPoint,
    pointFromPath,
    diffCopyContent,
    applyBrowserSelection,
  });
  host.__CONSORSOFFICE_CREATE_DOC_WINDOW_SPLIT__ = createDocWindowSplit;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
