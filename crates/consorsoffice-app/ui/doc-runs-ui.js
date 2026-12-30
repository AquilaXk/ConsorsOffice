(function (host) {
  "use strict";

  // Document-editor character formatting controller (PD-077): applies size, font, color,
  // highlight, bold, italic, underline, and strikethrough to the SELECTION only through the run
  // engine (doc-runs.js), keeps the toolbar in sync with the caret/selection, and delegates
  // paragraph/list/style/ruler controls to `doc-runs-para.js`.

  const BOOL_BUTTONS = {
    bold: "btn-stylebar-bold",
    italic: "btn-stylebar-italic",
    underline: "btn-stylebar-underline",
    strike: "btn-stylebar-strike",
    superscript: "btn-stylebar-sup",
    subscript: "btn-stylebar-sub",
  };
  const MIN_PT = 1;
  const MAX_PT = 819; // the run schema keeps 2..1638 half-points (PD-077)
  const DEFAULT_COLORS = { color: "FF0000", highlight: "FFFF00" };
  const DOC_DEFAULT_FONT = "맑은 고딕";
  const HWP_DEFAULT_FONT = "함초롬바탕";
  const MAX_AUTO_CORRECT_TAIL = 16;

  function plainRange(r) {
    return {
      startContainer: r.startContainer,
      startOffset: r.startOffset,
      endContainer: r.endContainer,
      endOffset: r.endOffset,
      collapsed: Boolean(r.collapsed),
    };
  }

  function createDocRunsUi(deps) {
    const { document, getActiveModule, captureWorkspaceSnapshot, commitDeferredUndoSnapshot, saveDocState, isComposing } = deps;
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const paraMod = host.__CONSORSOFFICE_DOC_RUNS_PARA__;
    let lastRange = null;
    let pending = null;
    let syncQueued = false;
    let selfApi = null;
    const lastColor = { ...DEFAULT_COLORS };
    const elCache = new Map();

    function byId(id) {
      const cached = elCache.get(id);
      if (cached && cached.isConnected !== false) return cached;
      const found = document.getElementById(id);
      if (found) elCache.set(id, found);
      return found;
    }

    const editor = () => byId("doc-editor");
    const isDocModule = () => ["DOC", "HWP"].includes(getActiveModule());
    const defaultFontName = () => (getActiveModule() === "HWP" ? HWP_DEFAULT_FONT : DOC_DEFAULT_FONT);
    const docRestricted = () => getActiveModule() === "DOC" && Boolean(host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(document, editor()));

    function hasOpenModalDialog() {
      const docked = host.__CONSORSOFFICE_DOCKED_PANELS__;
      if (docked?.hasForegroundModal) return docked.hasForegroundModal(document);
      return Array.from(document.querySelectorAll?.("dialog") || []).some(
        (dlg) => dlg.open && !dlg.classList?.contains?.("find-dialog") && !docked?.has?.(dlg.id)
      );
    }

    function isRootEditable(root) {
      if (!root) return false;
      if (root.getAttribute?.("contenteditable") === "false") return false;
      return root.isContentEditable !== false;
    }

    function isNonEditableNode(node, root) {
      let cur = node?.nodeType === 1 ? node : node?.parentElement;
      while (cur && cur !== root) {
        if (cur.id === "hwp-manuscript-preview") return true;
        if (cur.getAttribute?.("contenteditable") === "false" || cur.isContentEditable === false) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    function isMiniToolbarBlocked(root, live) {
      if (getActiveModule() !== "DOC") return true;
      if (!root || root.dataset?.eoDocFlavor === "pages") return true;
      if (document.getElementById("app")?.dataset?.docReading) return true;
      if (!isRootEditable(root)) return true;
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(root)) return true;
      if (hasOpenModalDialog()) return true;
      if (!live || live.collapsed || !insideEditor(live)) return true;
      return isNonEditableNode(live.startContainer, root) || isNonEditableNode(live.endContainer, root);
    }

    function canShowMiniToolbar(root, live) {
      return host.__CONSORSOFFICE_DOC_OPTIONS__?.miniToolbar?.() !== false && !isMiniToolbarBlocked(root, live);
    }

    function setFeedback(text) {
      const fb = byId("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    function insideEditor(range) {
      const root = editor();
      return Boolean(root && range && root.contains(range.startContainer) && root.contains(range.endContainer));
    }

    function currentRange() {
      const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
      if (sel?.rangeCount > 0) {
        const live = plainRange(sel.getRangeAt(0));
        if (insideEditor(live)) return live;
        const mapped = host.__CONSORSOFFICE_DOC_SPLIT__?.mapLiveRange?.(live);
        if (mapped && insideEditor(mapped)) {
          lastRange = mapped;
          return mapped;
        }
      }
      return insideEditor(lastRange) ? lastRange : null;
    }

    function rememberRange() {
      const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
      if (sel?.rangeCount > 0) {
        const live = plainRange(sel.getRangeAt(0));
        if (insideEditor(live)) {
          lastRange = live;
          return live;
        }
        const mapped = host.__CONSORSOFFICE_DOC_SPLIT__?.mapLiveRange?.(live);
        if (mapped && insideEditor(mapped)) {
          lastRange = mapped;
          return mapped;
        }
      }
      return insideEditor(lastRange) ? lastRange : null;
    }

    function setSelection(range) {
      const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
      if (!sel || typeof document.createRange !== "function" || !range) return;
      const split = host.__CONSORSOFFICE_DOC_SPLIT__;
      if (split?.isActive?.() && split.activePane?.() === "bottom") {
        lastRange = plainRange(range);
        split.afterCanonicalMutate?.(lastRange);
        return;
      }
      try {
        const r = document.createRange();
        r.setStart(range.startContainer, range.startOffset);
        r.setEnd(range.endContainer, range.endOffset);
        sel.removeAllRanges();
        sel.addRange(r);
        lastRange = plainRange(r);
      } catch {
        // A stale node (e.g. after an undo restore) simply leaves the selection unchanged.
      }
    }

    function baseHalfPt() {
      const root = editor();
      const fallback = getActiveModule() === "DOC" && root?.dataset?.eoDocFlavor === "pages" ? 22 : R.DEFAULT_HALF_PT;
      return R.cssSizeToHalfPt(root?.style?.fontSize) || fallback;
    }

    function withPending(state) {
      if (!pending || !state) return state;
      const out = { ...state };
      Object.keys(pending.patch).forEach((p) => {
        const v = pending.patch[p];
        if (R.BOOL_PROP_SET.has(p)) {
          out[p] = v === true;
        } else {
          out[p] = v ?? (p === "size" ? baseHalfPt() : "");
        }
      });
      return out;
    }

    function getState() {
      const root = editor();
      const range = currentRange();
      if (!root || !range) return null;
      return withPending(R.queryFormat(root, range, { baseHalfPt: baseHalfPt() }));
    }

    function withUndo(exec) {
      const pre = typeof captureWorkspaceSnapshot === "function" ? captureWorkspaceSnapshot(false) : null;
      const res = exec();
      if (res.changed) {
        onMutated();
        const root = editor();
        if (root) host.__CONSORSOFFICE_DOC_STYLES__?.afterDirectFormat?.({ document, editor: root, runs: selfApi });
        if (pre && typeof commitDeferredUndoSnapshot === "function") commitDeferredUndoSnapshot(pre);
      }
      return res;
    }

    function onMutated() {
      saveDocState?.();
      const root = editor();
      if (root && typeof host.Event === "function") root.dispatchEvent(new host.Event("eo-doc-mutated", { bubbles: true }));
      host.__CONSORSOFFICE_DOC_SPLIT__?.afterCanonicalMutate?.();
    }

    function dropPending() {
      pending = null;
    }

    function setPending(range, patch) {
      const keep = pending && pending.node === range.startContainer && pending.offset === range.startOffset;
      const base = keep ? pending.patch : {};
      pending = { patch: { ...base, ...R.normalizePatch(patch) }, node: range.startContainer, offset: range.startOffset };
    }

    function setCaretAtTextOffset(root, offset) {
      const p = R.pointAtTextOffset(root, offset, false);
      setSelection({ startContainer: p.node, startOffset: p.offset, endContainer: p.node, endOffset: p.offset, collapsed: true });
    }

    function refocusEditor(root) {
      const split = host.__CONSORSOFFICE_DOC_SPLIT__;
      if (split?.isActive?.() && split.activePane?.() === "bottom") {
        split.focusPane?.("bottom");
        return;
      }
      if (document.activeElement && document.activeElement !== root && typeof root.focus === "function") {
        root.focus({ preventScroll: true });
      }
    }

    function targetBlocks() {
      const root = editor();
      const range = currentRange();
      return root && range ? R.blocksInRange(root, range) : [];
    }

    function setPressed(id, value) {
      const el = byId(id);
      if (!el) return;
      let pressed = "false";
      if (value === R.MIXED) pressed = "mixed";
      else if (value === true) pressed = "true";
      el.setAttribute("aria-pressed", pressed);
      el.classList.toggle("active", value === true);
    }

    const para = paraMod.createDocRunsPara({
      document,
      byId,
      editor,
      getActiveModule,
      isDocModule,
      currentRange,
      setSelection,
      targetBlocks,
      setFeedback,
      setPressed,
      withUndo,
      onMutated,
      refocusEditor,
      syncToolbar,
      captureWorkspaceSnapshot,
      commitDeferredUndoSnapshot,
      docRestricted,
    });

    function applyPatch(patch, options = {}) {
      const root = editor();
      const none = { mode: "none", changed: false };
      if (!root || !isDocModule()) return none;
      const range = options.range || currentRange();
      if (!range || !insideEditor(range)) {
        setFeedback("서식을 적용할 글자를 먼저 선택하세요");
        return none;
      }
      let target = range;
      let mode = "range";
      if (range.collapsed) {
        const word = R.wordRangeAt(root, range.startContainer, range.startOffset);
        if (!word) {
          setPending(range, patch);
          refocusEditor(root);
          syncToolbar();
          return { mode: "pending", changed: false };
        }
        target = word;
        mode = "word";
      }
      const caretOffset = mode === "word" ? R.textOffsetOf(root, range.startContainer, range.startOffset) : 0;
      const exec = () => {
        const res = R.applyFormat(root, target, patch);
        if (res.range && mode === "range") setSelection(res.range);
        if (mode === "word") setCaretAtTextOffset(root, caretOffset);
        return res;
      };
      const res = options.undo === false ? exec() : withUndo(exec);
      if (options.undo === false && res.changed) {
        const liveRoot = editor();
        if (liveRoot) host.__CONSORSOFFICE_DOC_STYLES__?.afterDirectFormat?.({ document, editor: liveRoot, runs: selfApi });
      }
      dropPending();
      refocusEditor(root);
      syncToolbar();
      return { mode, changed: res.changed };
    }

    function toggle(prop, options) {
      const state = getState();
      const on = state ? state[prop] === true : false;
      return applyPatch({ [prop]: on ? null : true }, options);
    }

    function setSize(pt, options) {
      const clamped = Math.max(MIN_PT, Math.min(MAX_PT, Number.isFinite(pt) ? pt : 10));
      return applyPatch({ size: R.ptToHalfPt(clamped) }, options);
    }

    function bumpSize(deltaPt, options) {
      const state = getState();
      const half = Number.isInteger(state?.size) ? state.size : baseHalfPt();
      return setSize(half / 2 + deltaPt, options);
    }

    const setFont = (font, options) => applyPatch({ font, face: null }, options);

    function setColor(prop, hex, options) {
      const norm = R.normalizeColor(hex);
      if (norm) lastColor[prop] = norm;
      return applyPatch({ [prop]: norm }, options);
    }

    function toggleColor(prop, options) {
      const state = getState();
      const same = state && state[prop] === lastColor[prop];
      return applyPatch({ [prop]: same ? null : lastColor[prop] }, options);
    }

    function syncSizeControls(state) {
      const input = byId("doc-font-size-input");
      const badge = byId("doc-style-size-badge");
      const mixed = state.size === R.MIXED;
      const text = mixed ? "" : (state.size / 2).toFixed(1);
      if (input) {
        input.value = text;
        input.placeholder = mixed ? "혼합" : "";
        input.dataset.mixed = mixed ? "true" : "false";
      }
      if (badge) badge.textContent = mixed ? "혼합" : text + " pt";
    }

    function syncFontControls(state) {
      const select = byId("doc-font-select");
      const badge = byId("doc-style-font-badge");
      const fallback = editor()?.style?.fontFamily?.replace(/^["']|["']$/g, "") || defaultFontName();
      const font = state.font === R.MIXED ? "" : state.font || fallback;
      if (select) select.value = font;
      if (badge) badge.textContent = font || "혼합";
    }

    function syncColorButtons(state) {
      [["btn-stylebar-textcolor", "color"], ["btn-stylebar-highlight", "highlight"]].forEach(([id, prop]) => {
        const btn = byId(id);
        if (!btn) return;
        const v = state[prop];
        btn.setAttribute("aria-pressed", v && v !== R.MIXED ? "true" : "false");
        const shown = v && v !== R.MIXED ? "#" + v : "";
        btn.style.boxShadow = shown ? "inset 0 -3px 0 " + shown : "";
        btn.style.borderBottomColor = shown || "";
      });
    }

    function syncToolbar() {
      const state = getState();
      if (!state) return null;
      Object.entries(BOOL_BUTTONS).forEach(([prop, id]) => setPressed(id, state[prop]));
      syncSizeControls(state);
      syncFontControls(state);
      syncColorButtons(state);
      const blk = targetBlocks()[0];
      para.syncParagraphControls(blk);
      para.syncRuler(undefined, blk);
      return state;
    }

    function queueSync() {
      if (syncQueued) return;
      syncQueued = true;
      host.setTimeout?.(() => {
        syncQueued = false;
        if (isDocModule()) syncToolbar();
      }, 0);
    }

    function handleBeforeInput(ev) {
      if (
        getActiveModule() === "DOC" &&
        host.__CONSORSOFFICE_DOC_OPTIONS__?.dragDropEdit?.() === false &&
        (ev?.inputType === "insertFromDrop" || ev?.inputType === "deleteByDrag") &&
        !(ev?.dataTransfer?.files?.length > 0)
      ) {
        ev.preventDefault?.();
        return;
      }
      if (!pending || ev.isComposing || isComposing?.() || ev.inputType !== "insertText" || !ev.data) return;
      const root = editor();
      if (getActiveModule() === "DOC" && host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(root)) return dropPending();
      const range = currentRange();
      if (!root || !range?.collapsed || range.startContainer !== pending.node || range.startOffset !== pending.offset) return dropPending();
      ev.preventDefault?.();
      const patch = pending.patch;
      const exec = () => {
        const res = R.insertFormattedText(root, range.startContainer, range.startOffset, ev.data, patch);
        setSelection({
          startContainer: res.caret.node, startOffset: res.caret.offset,
          endContainer: res.caret.node, endOffset: res.caret.offset, collapsed: true,
        });
        return { changed: true };
      };
      withUndo(exec);
      dropPending();
      syncToolbar();
    }

    function syncMiniToolbar(root, sel, live) {
      const bar = byId("doc-mini-toolbar");
      if (!bar) return;
      const show = canShowMiniToolbar(root, live);
      bar.hidden = !show;
      if (!show) return;
      const container = bar.parentElement || root?.parentElement;
      const rect = sel?.getRangeAt?.(0)?.getBoundingClientRect?.();
      const hostRect = container?.getBoundingClientRect?.();
      if (rect && hostRect && (rect.width > 0 || rect.height > 0)) {
        const layoutPx = (px) => host.__CONSORSOFFICE_ZOOM__?.toLayout?.(px) ?? px;
        const scrollLeft = Number(container?.scrollLeft) || 0;
        const scrollTop = Number(container?.scrollTop) || 0;
        const barW = bar.offsetWidth || 128;
        const barH = bar.offsetHeight || 32;
        const containerW = container?.clientWidth || hostRect.width || 0;
        const rawLeft = layoutPx(rect.left - hostRect.left) + scrollLeft;
        const maxLeft = Math.max(scrollLeft + 8, scrollLeft + containerW - barW - 8);
        const left = Math.max(scrollLeft + 8, containerW > 0 ? Math.min(rawLeft, maxLeft) : rawLeft);
        const relTop = layoutPx(rect.top - hostRect.top);
        const relBottom = layoutPx(rect.bottom - hostRect.top);
        const top = relTop >= barH + 10 ? relTop + scrollTop - barH - 6 : Math.max(scrollTop + 6, relBottom + scrollTop + 6);
        bar.style.left = Math.round(left) + "px";
        bar.style.top = Math.round(top) + "px";
      }
      const st = getState();
      for (const btn of bar.querySelectorAll("[data-mini-cmd]")) {
        const cmd = btn.dataset.miniCmd;
        const active = cmd === "highlight" ? Boolean(st.highlight) : Boolean(st[cmd]);
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
    }

    function handleSelectionChange() {
      const root = editor();
      const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
      if (!root || !sel || sel.rangeCount === 0) {
        syncMiniToolbar(root, sel, null);
        return;
      }
      const live = plainRange(sel.getRangeAt(0));
      if (!insideEditor(live)) {
        syncMiniToolbar(root, sel, null);
        return;
      }
      lastRange = live;
      if (pending && !(live.collapsed && live.startContainer === pending.node && live.startOffset === pending.offset)) {
        dropPending();
      }
      queueSync();
      syncMiniToolbar(root, sel, live);
    }

    function handleKeydown(ev) {
      if (!isDocModule()) return;
      if (ev.key === "F9" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
        const root = editor();
        if (root && !docRestricted()) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run?.("field-update", {
            document, editor: root, module: getActiveModule(),
            runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ ?? host.__CONSORSOFFICE_DOC_RUNS__,
          });
          return;
        }
      }
      if (getActiveModule() === "DOC" && (ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.code !== "NumpadAdd" && (ev.code === "Equal" || ev.key === "=" || ev.key === "+")) {
        const root = editor();
        const target = ev.target || document.activeElement;
        if (root && target && root.contains(target)) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          if (!docRestricted()) toggle(ev.shiftKey ? "superscript" : "subscript");
          return;
        }
      }
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey) && ev.altKey && !ev.shiftKey) {
        const taskItems = para.paragraphTargets().filter((b) => paraMod.isItemOf(b, "task"));
        if (taskItems.length === 0) return;
        ev.preventDefault?.();
        if (!docRestricted()) para.toggleTaskChecked(taskItems);
        return;
      }
      if (ev.key !== "Tab" || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const items = para.paragraphTargets().filter((b) => paraMod.isListItem(b));
      if (items.length > 0) {
        ev.preventDefault?.();
        if (!docRestricted()) para.shiftListLevel(ev.shiftKey ? -1 : 1);
        return;
      }
      if (ev.shiftKey || getActiveModule() !== "DOC") return;
      const root = editor();
      const range = currentRange();
      if (!root || !range || root.dataset?.eoHfEdit || root.dataset?.eoGhostActive === "true") return;
      const startEl = range.startContainer?.nodeType === 1 ? range.startContainer : range.startContainer?.parentElement;
      if (startEl?.closest?.("table") || docRestricted()) return;
      ev.preventDefault?.();
      const exec = () => {
        if (!range.collapsed) {
          const liveSel = typeof host.getSelection === "function" ? host.getSelection() : null;
          if (liveSel?.rangeCount > 0) liveSel.getRangeAt(0).deleteContents?.();
        }
        const cur = currentRange() || range;
        if (pending && cur.startContainer === pending.node && cur.startOffset === pending.offset) {
          const res = R.insertFormattedText(root, cur.startContainer, cur.startOffset, "\t", pending.patch);
          setSelection({ startContainer: res.caret.node, startOffset: res.caret.offset, endContainer: res.caret.node, endOffset: res.caret.offset, collapsed: true });
          dropPending();
          return { changed: true };
        }
        dropPending();
        const tabNode = root.ownerDocument.createTextNode("\t");
        if (cur.startContainer.nodeType === 3) {
          const text = cur.startContainer;
          const val = String(text.data ?? text.nodeValue ?? "");
          const off = Math.max(0, Math.min(val.length, cur.startOffset));
          text.data = val.slice(0, off) + "\t" + val.slice(off);
          setSelection({ startContainer: text, startOffset: off + 1, endContainer: text, endOffset: off + 1, collapsed: true });
        } else {
          cur.startContainer.insertBefore(tabNode, cur.startContainer.childNodes[cur.startOffset] ?? null);
          setSelection({ startContainer: tabNode, startOffset: 1, endContainer: tabNode, endOffset: 1, collapsed: true });
        }
        return { changed: true };
      };
      withUndo(exec);
      syncToolbar();
    }

    function handleEditorClick(ev) {
      if (!isDocModule()) return;
      const target = ev.target;
      if (!target || target.nodeType !== 1 || target.tagName !== "LI" || !paraMod.isItemOf(target, "task")) return;
      const x = typeof ev.offsetX === "number"
        ? ev.offsetX
        : typeof target.getBoundingClientRect === "function" && typeof ev.clientX === "number"
          ? ev.clientX - (target.getBoundingClientRect().left || 0)
          : NaN;
      if (!Number.isFinite(x) || x < -2 || x > 20) return;
      ev.preventDefault?.();
      if (!docRestricted()) para.toggleTaskChecked([target]);
    }

    function applyLiveAutoCorrect(root) {
      const opts = host.__CONSORSOFFICE_DOC_OPTIONS__;
      const correctFn = opts?.autoCorrectAtCaret || opts?.autoCorrectText;
      if (typeof correctFn !== "function" || !root) return;
      const cfg = opts.getAll?.() || {};
      const anyAutoCorrect = cfg.autoCorrectQuotes || cfg.autoCorrectArrows || cfg.autoCorrectCap
        || cfg.autoCorrectTwoCaps || cfg.autoCorrectTableCaps || cfg.autoCorrectWeekdays
        || cfg.autoCorrectCapsLock || cfg.autoCorrectReplaceList || cfg.autoCorrectOrdinals || cfg.autoCorrectDashes;
      if (!anyAutoCorrect) return;
      const range = currentRange();
      const node = range?.collapsed ? range.startContainer : null;
      if (!node || node.nodeType !== 3 || !root.contains(node) || !isRootEditable(root) || isNonEditableNode(node, root)) return;
      const curData = String(node.data ?? "");
      const rawOffset = Number(range.startOffset);
      if (!Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset > curData.length) return;
      const offset = rawOffset;
      const tailStart = Math.max(0, offset - MAX_AUTO_CORRECT_TAIL);
      const tail = curData.slice(tailStart, offset);
      const next = correctFn(tail, tailStart === 0, {
        inTable: Boolean(node.parentElement?.closest?.("td, th")),
      });
      if (typeof next !== "string" || !next || next === tail) return;
      node.data = curData.slice(0, tailStart) + next + curData.slice(offset);
      const nextCaret = tailStart + next.length;
      setSelection({
        startContainer: node,
        startOffset: nextCaret,
        endContainer: node,
        endOffset: nextCaret,
        collapsed: true,
      });
      lastRange = currentRange();
      onMutated();
    }

    function handleInput(ev) {
      if (!isDocModule()) return;
      if (getActiveModule() !== "DOC" || docRestricted()) return;
      if (ev?.inputType === "insertParagraph") {
        const blk = para.paragraphTargets()[0];
        if (blk && paraMod.isItemOf(blk, "task") && blk.dataset.eoChecked === "true" && !(blk.textContent || "").trim()) {
          blk.dataset.eoChecked = "false";
        }
        return;
      }
      if (ev?.isComposing || isComposing?.() || String(ev?.inputType || "").startsWith("insertComposition")) return;
      if (ev?.inputType && ev.inputType !== "insertText" && ev.inputType !== "insertReplacementText") return;
      applyLiveAutoCorrect(editor());
    }

    function bind() {
      const root = editor();
      if (!root) return;
      document.addEventListener?.("selectionchange", handleSelectionChange);
      document.addEventListener?.("eo-doc-options-change", () => {
        para.syncRuler();
        handleSelectionChange();
      });
      root.addEventListener("beforeinput", handleBeforeInput);
      root.addEventListener("keydown", handleKeydown);
      root.addEventListener("click", handleEditorClick);
      root.addEventListener("input", handleInput);
      root.addEventListener("dragstart", (ev) => {
        if (getActiveModule() === "DOC" && host.__CONSORSOFFICE_DOC_OPTIONS__?.dragDropEdit?.() === false) {
          ev.preventDefault?.();
        }
      });
      root.addEventListener("drop", (ev) => {
        if (getActiveModule() === "DOC" && host.__CONSORSOFFICE_DOC_OPTIONS__?.dragDropEdit?.() === false) {
          if (!ev?.dataTransfer?.files?.length) ev.preventDefault?.();
        }
      });
      document.addEventListener?.("focusin", (ev) => {
        const curRoot = editor();
        if (curRoot && ev?.target && !curRoot.contains(ev.target) && !byId("doc-mini-toolbar")?.contains?.(ev.target)) {
          syncMiniToolbar(curRoot, null, null);
        }
      });
      const miniBar = byId("doc-mini-toolbar");
      if (miniBar) {
        for (const btn of miniBar.querySelectorAll("[data-mini-cmd]")) {
          btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
          btn.addEventListener("click", () => {
            const curRoot = editor();
            if (!canShowMiniToolbar(curRoot, currentRange()) || docRestricted()) {
              miniBar.hidden = true;
              return;
            }
            const cmd = btn.dataset.miniCmd;
            if (cmd === "highlight") toggleColor("highlight");
            else if (cmd) toggle(cmd);
          });
        }
        const miniCopilot = byId("btn-mini-copilot");
        if (miniCopilot) {
          miniCopilot.addEventListener("mousedown", (ev) => ev.preventDefault?.());
          miniCopilot.addEventListener("click", () => {
            const curRoot = editor();
            const range = currentRange();
            if (!canShowMiniToolbar(curRoot, range) || docRestricted()) {
              miniBar.hidden = true;
              return;
            }
            const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
            const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
            const rangeRect = liveRange?.getBoundingClientRect?.();
            const barRect = miniBar.getBoundingClientRect?.();
            const anchorRect = rangeRect && (rangeRect.width > 0 || rangeRect.height > 0)
              ? rangeRect
              : (barRect && (barRect.width > 0 || barRect.height > 0) ? barRect : undefined);
            miniBar.hidden = true;
            host.__CONSORSOFFICE_COPILOT_INLINE_TRIGGER__?.({ anchorRect });
          });
        }
      }
      para.syncRuler();
      const rulerScroll = document.querySelector?.(".doc-scroll-container");
      rulerScroll?.addEventListener?.("scroll", () => para.syncRuler(), { passive: true });
      host.addEventListener?.("resize", () => para.syncRuler());
      Object.entries(para.RULER_PINS).forEach(([id, prop]) => {
        const pin = document.getElementById(id);
        if (pin) para.bindRulerPin(pin, prop);
      });
    }

    const api = {
      bind, applyPatch, toggle, setSize, bumpSize, setFont, setColor, toggleColor, getState, syncToolbar,
      shiftIndent: para.shiftIndent,
      setBlockIndent: para.setBlockIndent,
      setAlign: para.setAlign,
      setLineSpacing: para.setLineSpacing,
      setLineSpacingRule: para.setLineSpacingRule,
      lineSpecOf: para.lineSpecOf,
      showLineSpacing: para.showLineSpacing,
      setSpacing: para.setSpacing,
      applyParagraphProps: para.applyParagraphProps,
      paragraphTargets: para.paragraphTargets,
      toggleList: para.toggleList,
      clearList: para.clearList,
      toggleTaskChecked: para.toggleTaskChecked,
      shiftListLevel: para.shiftListLevel,
      setStyle: para.setStyle,
      styleNameOf: para.styleNameOf,
      syncStyleOptions: para.syncStyleOptions,
      syncRuler: para.syncRuler,
      resolveRulerScale: paraMod.resolveRulerScale,
      handleBeforeInput,
      handleSelectionChange,
      currentRange,
      rememberRange,
      setSelection,
      withUndo,
      onMutated,
      getPending: () => pending,
      getLastRange: () => lastRange,
      setLastRange: (r) => { lastRange = r ? plainRange(r) : null; },
    };
    selfApi = api;
    return api;
  }

  host.__CONSORSOFFICE_DOC_RUNS_UI__ = {
    niceStepCeil: (...args) => host.__CONSORSOFFICE_DOC_RUNS_PARA__.niceStepCeil(...args),
    resolveRulerScale: (...args) => host.__CONSORSOFFICE_DOC_RUNS_PARA__.resolveRulerScale(...args),
  };
  host.__CONSORSOFFICE_CREATE_DOC_RUNS_UI__ = createDocRunsUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
