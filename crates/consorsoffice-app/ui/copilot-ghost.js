// 문서 편집기(#doc-editor)와 슬라이드 텍스트 개체 편집(.slide-el-textbox·표 셀)의 인라인 자동 완성 오버레이(Tab 수락 / Esc 닫기).
// 편집 DOM 밖 오버레이에만 그려 수락 전까지 저장·자동저장·Undo 기록을 오염시키지 않는다.

(function (host) {
  "use strict";

  const STORAGE_KEY = "consorsoffice.copilot.ghost.v1";
  const DEBOUNCE_MS = 950;
  const MAX_GHOST_CHARS = 160;
  const CONTEXT_TAIL_CHARS = 600;
  const MAX_LRU_ENTRIES = 64;

  function createCopilotGhost(deps) {
    const {
      document,
      win = host,
      invokeIpc,
      getActiveModule,
      isModelConfigured,
      getProviderPayload,
      getFastProviderPayload,
      isPanelBusy,
      isImeComposing,
      captureWorkspaceSnapshot,
      commitDeferredUndoSnapshot,
      noteActivity,
      getWorkspacePanels,
      onAiEditCommitted,
    } = deps;
    const { clipCodePoints } = host.__CONSORSOFFICE_COPILOT_TEXT__;
    const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;

    let enabled = readStoredEnabled();
    let timerId = null;
    let activeSuggestion = null;
    let overlayEl = null;
    let ghostSheet = null;
    let requestSeq = 0;
    let activeReqId = "";
    let suppressSchedule = false;
    const lruCache = new Map();
    const ghostCacheKey = "ghost-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);

    function getLru(key) {
      if (!lruCache.has(key)) return null;
      const val = lruCache.get(key);
      lruCache.delete(key);
      lruCache.set(key, val);
      return val;
    }

    function setLru(key, val) {
      if (!key || !val) return;
      if (lruCache.has(key)) lruCache.delete(key);
      else if (lruCache.size >= MAX_LRU_ENTRIES) {
        const oldest = lruCache.keys().next().value;
        if (oldest !== undefined) lruCache.delete(oldest);
      }
      lruCache.set(key, val);
    }

    function syncParaMarkMask(editor, block) {
      if (typeof win.CSSStyleSheet !== "function" || !("adoptedStyleSheets" in document)) return;
      if (!editor || !block) {
        if (ghostSheet) {
          document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== ghostSheet);
          ghostSheet = null;
        }
        return;
      }
      const nth = Array.prototype.indexOf.call(editor.children || [], block) + 1;
      if (nth <= 0) return;
      if (!ghostSheet) {
        ghostSheet = new win.CSSStyleSheet();
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, ghostSheet];
      }
      ghostSheet.replaceSync(
        `#doc-editor[data-eo-ghost-active="true"] > :nth-child(${nth})::after { content: none !important; }`,
      );
    }

    function readStoredEnabled() {
      try {
        const storage = win.localStorage;
        const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
        const val = mig?.readStorageItem ? mig.readStorageItem(storage, STORAGE_KEY) : storage?.getItem?.(STORAGE_KEY);
        return val === "on";
      } catch {
        return false;
      }
    }

    function writeStoredEnabled(val) {
      try {
        win.localStorage?.setItem?.(STORAGE_KEY, val ? "on" : "off");
      } catch {
        // Ignore storage quota/opaque-origin errors.
      }
    }

    function clearTimer() {
      if (timerId !== null) {
        win.clearTimeout?.(timerId);
        timerId = null;
      }
    }

    function dismiss() {
      clearTimer();
      requestSeq += 1;
      if (activeReqId) {
        const cancelId = activeReqId;
        activeReqId = "";
        void Promise.resolve(
          invokeIpc("run_smart_assistant", JSON.stringify({ action: "copilot_cancel", requestId: cancelId })),
        ).catch(() => {});
      }
      const prior = activeSuggestion;
      activeSuggestion = null;
      const ed = document.getElementById("doc-editor");
      if (ed?.dataset) delete ed.dataset.eoGhostActive;
      if (prior?.editor?.dataset) delete prior.editor.dataset.eoGhostActive;
      syncParaMarkMask(null, null);
      if (overlayEl) {
        overlayEl.remove();
        overlayEl = null;
      }
    }

    function setEnabled(next) {
      enabled = Boolean(next);
      writeStoredEnabled(enabled);
      if (!enabled) dismiss();
      return enabled;
    }

    const isGhostModule = (mod) => mod === "DOC" || mod === "SLIDE";

    function collapsedSelectionRange() {
      const sel = win.getSelection?.();
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
      return sel.getRangeAt(0);
    }

    // Only suggest when the collapsed caret sits at the end of the edited text.
    function isCaretAtBlockEnd(range, block) {
      if (!document.createRange) return true;
      const tailRange = document.createRange();
      if (typeof tailRange.selectNodeContents === "function") {
        tailRange.selectNodeContents(block);
        tailRange.setStart(range.endContainer, range.endOffset);
        return String(tailRange.toString?.() || "").trim().length === 0;
      }
      if (range.endContainer?.nodeType === 3) {
        return range.endOffset >= String(range.endContainer.data || "").length;
      }
      if (range.endContainer === block) {
        return Number(range.endOffset) >= (block.childNodes?.length || 0);
      }
      return true;
    }

    function docCaretContext() {
      const editor = document.getElementById("doc-editor");
      if (!editor) return null;
      const range = collapsedSelectionRange();
      if (!range || !editor.contains(range.startContainer)) return null;

      let block = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      while (block && block.parentElement !== editor) block = block.parentElement;
      if (!block) return null;
      const tag = (block.tagName || "").toLowerCase();
      if (tag !== "p" && tag !== "li" && tag !== "blockquote") return null;

      const fullText = String(block.textContent || "");
      if (fullText.trim().length < 4) return null;
      if (!isCaretAtBlockEnd(range, block)) return null;

      const savedRange = typeof range.cloneRange === "function" ? range.cloneRange() : range;
      return { module: "DOC", editor, block, container: editor.parentElement, range: savedRange, blockText: fullText };
    }

    function slideCaretContext() {
      const range = collapsedSelectionRange();
      if (!range) return null;
      let node = range.startContainer;
      if (node?.nodeType === 3) node = node.parentElement;
      else if (node?.nodeType !== 1) node = node?.parentElement;
      const editable = node?.closest?.('[contenteditable="plaintext-only"]');
      if (!editable) return null;
      const layer = document.getElementById("slide-canvas-layer");
      const card = editable.closest?.(".slide-el");
      if (!layer || !card || !layer.contains(editable) || !card.contains(editable)) return null;

      const fullText = String(editable.textContent || "");
      if (fullText.trim().length < 4) return null;
      if (!isCaretAtBlockEnd(range, editable)) return null;

      const savedRange = typeof range.cloneRange === "function" ? range.cloneRange() : range;
      const mirror = Boolean(editable.classList?.contains?.("slide-el-textbox"));
      return { module: "SLIDE", editor: card, editable, block: editable, container: card, range: savedRange, blockText: fullText, mirror };
    }

    function caretContextAtBlockEnd() {
      const mod = getActiveModule?.();
      if (mod === "DOC") return docCaretContext();
      if (mod === "SLIDE") return slideCaretContext();
      return null;
    }

    const NAV_KEYS = new Set([
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Home",
      "End",
      "PageUp",
      "PageDown",
    ]);

    function renderGhostOverlay(target, text) {
      if (overlayEl) {
        overlayEl.remove();
        overlayEl = null;
      }
      const container = target.container || target.editor?.parentElement;
      if (!container) return;

      const isSlide = target.module === "SLIDE";
      const mirror = isSlide && target.mirror === true;
      const box = document.createElement("div");
      box.className = "eo-copilot-ghost-overlay eo-copilot-transient";
      box.dataset.copilotGhost = "true";
      box.setAttribute("aria-hidden", "true");
      if (!mirror) box.textContent = text + "  [Tab]";

      const hostRect = container.getBoundingClientRect?.() || { left: 0, top: 0, width: 0 };
      const blockRect = target.block.getBoundingClientRect?.() || { left: 0, top: 0, width: 320, height: 20 };
      const caretRect = target.range.getBoundingClientRect?.();
      const hasCaretRect = caretRect && (caretRect.width > 0 || caretRect.height > 0);
      const zoomScale =
        Number(container.offsetWidth) > 0 && Number(hostRect.width) > 0
          ? hostRect.width / container.offsetWidth
          : 1;
      const borderLeft = Number(container.clientLeft) || 0;
      const borderTop = Number(container.clientTop) || 0;

      const styleTarget =
        target.range?.endContainer?.nodeType === 1
          ? target.range.endContainer
          : target.range?.endContainer?.parentElement || target.block;
      const style = win.getComputedStyle?.(styleTarget) || win.getComputedStyle?.(target.block);
      if (style) {
        const family = style.getPropertyValue?.("font-family") || style.fontFamily;
        if (family) box.style.setProperty("font-family", family);
        const size = Number.parseFloat(style.fontSize);
        if (Number.isFinite(size) && size > 0) box.style.setProperty("font-size", `${size}px`);
        if (!mirror && hasCaretRect && Number(caretRect.height) > 0) {
          box.style.setProperty("line-height", `${caretRect.height / zoomScale}px`);
        } else if (style.lineHeight) {
          box.style.setProperty("line-height", style.lineHeight);
        }
        if (isSlide) {
          const weight = style.getPropertyValue?.("font-weight") || style.fontWeight;
          if (weight) box.style.setProperty("font-weight", weight);
          const fontStyle = style.getPropertyValue?.("font-style") || style.fontStyle;
          if (fontStyle) box.style.setProperty("font-style", fontStyle);
          const spacing = style.getPropertyValue?.("letter-spacing") || style.letterSpacing;
          if (spacing) box.style.setProperty("letter-spacing", spacing);
          const align = style.getPropertyValue?.("text-align") || style.textAlign;
          if (align) box.style.setProperty("text-align", align);
          const decoration = style.getPropertyValue?.("text-decoration") || style.textDecoration;
          if (decoration) box.style.setProperty("text-decoration", decoration);
        }
      }

      if (mirror) {
        const es = win.getComputedStyle?.(target.block) || style;
        const px = (prop) => {
          const value = Number.parseFloat(es?.getPropertyValue?.(prop) || es?.[prop] || "0");
          return Number.isFinite(value) ? value : 0;
        };
        const bl = px("border-left-width"), br = px("border-right-width");
        const bt = px("border-top-width"), bb = px("border-bottom-width");
        const pl = px("padding-left"), pr = px("padding-right");
        const pt = px("padding-top"), pb = px("padding-bottom");
        const contentLeft = Number(blockRect.left) + (bl + pl) * zoomScale;
        const contentTop = Number(blockRect.top) + (bt + pt) * zoomScale;
        const contentW = Math.max(0, Number(blockRect.width) - (bl + br + pl + pr) * zoomScale);
        const contentH = Math.max(0, Number(blockRect.height) - (bt + bb + pt + pb) * zoomScale);
        const leftPx = (contentLeft - hostRect.left) / zoomScale - borderLeft + (Number(container.scrollLeft) || 0);
        const topPx = (contentTop - hostRect.top) / zoomScale - borderTop + (Number(container.scrollTop) || 0);
        const prefix = document.createElement("span");
        prefix.textContent = target.blockText || "";
        prefix.style.setProperty("color", "transparent");
        prefix.style.setProperty("user-select", "none");
        const ghost = document.createElement("span");
        ghost.textContent = text + "  [Tab]";
        box.appendChild(prefix);
        box.appendChild(ghost);
        box.style.setProperty("left", `${Math.round(leftPx * 100) / 100}px`);
        box.style.setProperty("top", `${Math.round(topPx * 100) / 100}px`);
        box.style.setProperty("width", `${Math.round((contentW / zoomScale) * 100) / 100}px`);
        box.style.setProperty("height", `${Math.round((contentH / zoomScale) * 100) / 100}px`);
        box.style.setProperty("max-width", "none");
        box.style.setProperty("overflow", "hidden");
        box.style.setProperty("box-sizing", "border-box");
        box.style.setProperty("white-space", "pre-wrap");
        box.style.setProperty("overflow-wrap", "anywhere");
      } else {
        const rawLeft = hasCaretRect ? caretRect.left : blockRect.left + Math.min(blockRect.width * 0.6, 240);
        const rawTop = hasCaretRect ? caretRect.top : blockRect.top;
        const leftPx = (rawLeft - hostRect.left) / zoomScale - borderLeft + (Number(container.scrollLeft) || 0);
        const topPx = (rawTop - hostRect.top) / zoomScale - borderTop + (Number(container.scrollTop) || 0);
        if (isSlide) {
          const editableRect = target.block?.getBoundingClientRect?.();
          if (editableRect) {
            const availW = (Number(editableRect.right) - rawLeft) / zoomScale;
            const availH = (Number(editableRect.bottom) - rawTop) / zoomScale;
            if (Number.isFinite(availW) && availW > 0) box.style.setProperty("max-width", `${Math.max(16, Math.round(availW))}px`);
            if (Number.isFinite(availH) && availH > 0) box.style.setProperty("max-height", `${Math.max(16, Math.round(availH))}px`);
            box.style.setProperty("overflow", "hidden");
          }
        }
        box.style.setProperty("left", `${Math.max(8, Math.round(leftPx))}px`);
        box.style.setProperty("top", `${Math.max(4, Math.round(topPx))}px`);
      }
      container.appendChild(box);
      if (target.editor?.dataset) target.editor.dataset.eoGhostActive = "true";
      if (isSlide) syncParaMarkMask(null, null);
      else syncParaMarkMask(target.editor, target.block);
      overlayEl = box;
    }

    function repositionActiveOverlay() {
      if (!activeSuggestion) return;
      const liveTarget = caretContextAtBlockEnd();
      if (
        !liveTarget ||
        liveTarget.block !== activeSuggestion.block ||
        liveTarget.blockText !== activeSuggestion.expectedBlockText
      ) {
        dismiss();
        return;
      }
      renderGhostOverlay(liveTarget, activeSuggestion.text);
    }

    function cleanGhostCompletion(rawReply, prefixText) {
      let txt = String(rawReply ?? "").trim();
      if (!txt) return "";
      txt = txt.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").replace(/\r?\n[\s\S]*$/, "").trim();
      const tail = prefixText.trim().slice(-24);
      if (tail && txt.startsWith(tail)) {
        txt = txt.slice(tail.length).trimStart();
      }
      if (!txt) return "";
      const needsLeadingSpace = prefixText.length > 0 && !/\s$/.test(prefixText) && /^[A-Za-z0-9]/.test(txt);
      return clipCodePoints((needsLeadingSpace ? " " : "") + txt, MAX_GHOST_CHARS);
    }

    function buildCacheKey(provider, snippet) {
      return `${String(provider?.kind || "")}:${String(provider?.model || "")}\u0000${snippet}`;
    }

    function applyGhostSuggestion(target, suggestion) {
      activeSuggestion = {
        text: suggestion,
        module: target.module || "DOC",
        editor: target.editor || null,
        editable: target.editable || null,
        container: target.container || null,
        block: target.block,
        expectedBlockText: target.blockText,
        skipCaretCheck: Boolean(target.skipCaretCheck),
      };
      renderGhostOverlay(target, suggestion);
    }

    async function requestSuggestion() {
      if (!enabled || isPanelBusy?.() || isImeComposing?.() || !isModelConfigured?.()) return;
      const target = caretContextAtBlockEnd();
      if (!target) return;

      const primaryProvider = getProviderPayload();
      const fastProvider = typeof getFastProviderPayload === "function" ? getFastProviderPayload() : primaryProvider;
      const snippet = clipCodePoints(target.blockText, CONTEXT_TAIL_CHARS);
      const lruKey = buildCacheKey(fastProvider, target.blockText);
      const cached = getLru(lruKey);
      if (cached) {
        applyGhostSuggestion(target, cached);
        return;
      }

      const mySeq = ++requestSeq;
      const reqId = "cp-ghost-" + Date.now().toString(36) + "-" + mySeq;
      activeReqId = reqId;
      const targetModule = target.module || "DOC";

      const baseReq = {
        action: "copilot_run",
        requestId: reqId,
        promptCacheKey: ghostCacheKey,
        mode: "ask",
        module: targetModule,
        lightweight: true,
        prompt: "현재 문단의 마지막 문장에 자연스럽게 이어질 다음 구절만 한 줄(80자 이내, 따옴표·설명 없이 이어질 텍스트만)로 제안하세요.",
        history: [],
        selection: { range: "텍스트 예측" },
        context: targetModule === "SLIDE"
          ? {
            slide: {
              activeIndex: 0,
              slides: [{ title: "", bullets: [snippet], notes: "", layout: "" }],
            },
          }
          : {
            doc: {
              paragraphs: [snippet],
              omittedParagraphs: 0,
            },
          },
      };

      const canFallback = Boolean(
        fastProvider?.model && primaryProvider?.model && fastProvider.model !== primaryProvider.model,
      );
      try {
        let res;
        try {
          res = await invokeIpc("run_smart_assistant", JSON.stringify({ ...baseReq, provider: fastProvider }));
        } catch (err) {
          if (mySeq !== requestSeq || !canFallback) throw err;
          activeReqId = reqId + "-fb";
          res = await invokeIpc("run_smart_assistant", JSON.stringify({
            ...baseReq,
            requestId: reqId + "-fb",
            provider: primaryProvider,
          }));
        }
        if (mySeq !== requestSeq) return;
        activeReqId = "";
        const liveTarget = caretContextAtBlockEnd();
        if (
          !liveTarget
          || liveTarget.module !== targetModule
          || liveTarget.block !== target.block
          || liveTarget.blockText !== target.blockText
        ) return;
        const suggestion = cleanGhostCompletion(res?.reply, liveTarget.blockText);
        if (!suggestion) return;
        setLru(lruKey, suggestion);
        applyGhostSuggestion(liveTarget, suggestion);
      } catch {
        if (mySeq === requestSeq) activeReqId = "";
      }
    }

    function scheduleSuggestion() {
      const mod = getActiveModule?.();
      if (
        activeSuggestion
        && enabled
        && isGhostModule(mod)
        && (activeSuggestion.module || "DOC") === mod
        && isModelConfigured?.()
        && !isImeComposing?.()
      ) {
        const liveTarget = caretContextAtBlockEnd();
        if (
          liveTarget
          && liveTarget.block === activeSuggestion.block
          && liveTarget.blockText.startsWith(activeSuggestion.expectedBlockText)
        ) {
          const typed = liveTarget.blockText.slice(activeSuggestion.expectedBlockText.length);
          if (typed.length > 0 && activeSuggestion.text.startsWith(typed)) {
            const remaining = activeSuggestion.text.slice(typed.length);
            if (remaining.length > 0) {
              clearTimer();
              requestSeq += 1;
              activeReqId = "";
              applyGhostSuggestion(liveTarget, remaining);
              const activeProvider = typeof getFastProviderPayload === "function"
                ? getFastProviderPayload()
                : getProviderPayload?.();
              setLru(
                buildCacheKey(activeProvider, liveTarget.blockText),
                remaining,
              );
              return;
            }
          }
        }
      }
      dismiss();
      if (!enabled || !isGhostModule(getActiveModule?.()) || !isModelConfigured?.()) return;
      timerId = win.setTimeout?.(() => {
        timerId = null;
        void requestSuggestion();
      }, DEBOUNCE_MS) ?? null;
    }

    function appendBeforeTrailingBr(block, node) {
      const last = block.lastChild;
      if (last && last.nodeType === 1 && String(last.tagName || "").toUpperCase() === "BR") {
        const prev = last.previousSibling;
        block.insertBefore(node, last);
        if (!prev || prev.nodeType !== 1 || String(prev.tagName || "").toUpperCase() !== "BR") {
          last.remove();
        }
        return;
      }
      block.appendChild(node);
    }

    function placeCaretAtBlockEnd(block) {
      const sel = win.getSelection?.();
      if (!sel || !document.createRange) return;
      const r = document.createRange();
      const last = block.lastChild;
      const count = block.childNodes?.length || 0;
      const endIdx =
        last && last.nodeType === 1 && String(last.tagName || "").toUpperCase() === "BR"
          ? Math.max(0, count - 1)
          : count;
      if (typeof r.setStart === "function") {
        r.setStart(block, endIdx);
        r.setEnd(block, endIdx);
      } else if (typeof r.selectNodeContents === "function") {
        r.selectNodeContents(block);
        r.collapse(false);
      }
      sel.removeAllRanges?.();
      sel.addRange?.(r);
    }

    function emitInputEvent(el) {
      let event = null;
      const EventCtor = win.Event || host.Event || (typeof Event === "function" ? Event : null);
      if (EventCtor) {
        try {
          event = new EventCtor("input", { bubbles: true });
        } catch {
          event = null;
        }
      }
      if (!event && typeof document.createEvent === "function") {
        event = document.createEvent("Event");
        event?.initEvent?.("input", true, true);
      }
      if (event) {
        el.dispatchEvent?.(event);
        return;
      }
      el.dispatchEvent?.({ type: "input", target: el });
    }

    function acceptDocSuggestion(suggestion) {
      const editor = document.getElementById("doc-editor");
      const { text, block, expectedBlockText, skipCaretCheck } = suggestion;
      const liveTarget = skipCaretCheck ? { block } : caretContextAtBlockEnd();
      dismiss();
      if (
        !editor ||
        !editor.contains(block) ||
        !liveTarget ||
        (liveTarget.module && liveTarget.module !== "DOC") ||
        liveTarget.block !== block ||
        String(block.textContent || "") !== expectedBlockText
      ) {
        return false;
      }

      const beforeSnap = captureWorkspaceSnapshot?.(false);
      if (docHtml?.isTrackChangesActive?.(editor)) {
        const revId = docHtml.nextRevisionId(editor);
        const ins = document.createElement("ins");
        ins.className = "eo-rev-ins";
        ins.dataset.eoRevId = String(revId);
        ins.dataset.eoRevAuthor = "코파일럿";
        ins.dataset.eoRevDate = new Date().toISOString();
        ins.textContent = text;
        appendBeforeTrailingBr(block, ins);
      } else {
        appendBeforeTrailingBr(block, document.createTextNode(text));
      }

      placeCaretAtBlockEnd(block);

      if (beforeSnap) {
        commitDeferredUndoSnapshot?.(beforeSnap, { actor: "ai", source: "ghost" });
        onAiEditCommitted?.({ module: getActiveModule?.() || "DOC", label: "텍스트 예측 삽입", locations: [{ module: getActiveModule?.() || "DOC", label: "텍스트 예측" }], beforeSnapshot: beforeSnap, afterSnapshot: captureWorkspaceSnapshot?.(false) });
      }
      host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
      host.__CONSORSOFFICE_COPILOT_INLINE__?.markPagesLossDirty?.(document);
      noteActivity?.();
      const panels = getWorkspacePanels?.();
      panels?.saveActiveDocTabState?.();
      panels?.computeSmartStats?.();
      return true;
    }

    function acceptSlideSuggestion(suggestion) {
      const { text, block, expectedBlockText, skipCaretCheck } = suggestion;
      const layer = document.getElementById("slide-canvas-layer");
      const card = suggestion.container || block?.closest?.(".slide-el");
      const liveTarget = skipCaretCheck ? { module: "SLIDE", block } : caretContextAtBlockEnd();
      dismiss();
      if (
        !layer ||
        !card ||
        !block ||
        !layer.contains(block) ||
        !card.contains(block) ||
        !liveTarget ||
        liveTarget.module !== "SLIDE" ||
        liveTarget.block !== block ||
        String(block.textContent || "") !== expectedBlockText ||
        getActiveModule?.() !== "SLIDE"
      ) {
        return false;
      }

      const beforeSnap = captureWorkspaceSnapshot?.(false);
      appendBeforeTrailingBr(block, document.createTextNode(text));
      placeCaretAtBlockEnd(block);
      block.dataset.eoGhostAccepted = "1";
      suppressSchedule = true;
      try {
        emitInputEvent(block);
      } finally {
        suppressSchedule = false;
        delete block.dataset.eoGhostAccepted;
      }
      if (beforeSnap) {
        commitDeferredUndoSnapshot?.(beforeSnap, { actor: "ai", source: "ghost" });
        onAiEditCommitted?.({ module: "SLIDE", label: "텍스트 예측 삽입", locations: [{ module: "SLIDE", label: "텍스트 예측" }], beforeSnapshot: beforeSnap, afterSnapshot: captureWorkspaceSnapshot?.(false) });
      }
      noteActivity?.();
      return true;
    }

    function acceptSuggestion() {
      if (!activeSuggestion) return false;
      const suggestion = activeSuggestion;
      if ((suggestion.module || "DOC") === "SLIDE") return acceptSlideSuggestion(suggestion);
      return acceptDocSuggestion(suggestion);
    }

    function showSuggestionForTest(text) {
      const target = caretContextAtBlockEnd();
      const editor = target?.editor || document.getElementById("doc-editor");
      const block = target?.block || editor?.querySelector?.("p, h1, h2, h3, h4, li, blockquote");
      if (!editor || !block) return false;
      const blockText = String(block.textContent || "");
      const moduleName = target?.module || "DOC";
      activeSuggestion = {
        text: String(text),
        module: moduleName,
        editor,
        editable: target?.editable || null,
        container: target?.container || editor.parentElement || null,
        block,
        expectedBlockText: blockText,
        skipCaretCheck: !target,
      };
      renderGhostOverlay(
        target || { module: moduleName, editor, block, container: editor.parentElement, range: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) } },
        String(text),
      );
      return true;
    }

    function bind() {
      let lastCompEndAt = -Infinity;
      const onCompositionEnd = (ev) => {
        const ts = Number(ev?.timeStamp);
        if (Number.isFinite(ts)) lastCompEndAt = ts;
        scheduleSuggestion();
      };
      const onKeydown = (ev) => {
        if (!activeSuggestion) return;
        const ts = Number(ev.timeStamp);
        const withinPostComp = Number.isFinite(ts) && ts - lastCompEndAt >= 0 && ts - lastCompEndAt < 50;
        if (ev.isComposing || ev.keyCode === 229 || withinPostComp || isImeComposing?.()) return;
        if (ev.key === "Tab" && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          if (acceptSuggestion()) {
            ev.preventDefault?.();
            ev.stopPropagation?.();
            ev.stopImmediatePropagation?.();
          }
          return;
        }
        if (ev.key === "Escape") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          dismiss();
          return;
        }
        if (NAV_KEYS.has(ev.key)) {
          dismiss();
        }
      };
      const onInput = () => {
        if (suppressSchedule) return;
        if (isImeComposing?.()) {
          dismiss();
          return;
        }
        scheduleSuggestion();
      };

      const editor = document.getElementById("doc-editor");
      if (editor) {
        editor.addEventListener("compositionend", onCompositionEnd);
        editor.addEventListener("keydown", onKeydown, true);
        editor.addEventListener("input", onInput);
        for (const evt of ["click", "blur"]) {
          editor.addEventListener(evt, () => dismiss());
        }
      }
      const slideLayer = document.getElementById("slide-canvas-layer");
      if (slideLayer) {
        slideLayer.addEventListener("compositionend", onCompositionEnd);
        slideLayer.addEventListener("keydown", onKeydown, true);
        slideLayer.addEventListener("input", onInput);
        slideLayer.addEventListener("click", () => dismiss());
        slideLayer.addEventListener("focusout", () => dismiss());
      }

      win.addEventListener?.("resize", repositionActiveOverlay);
      const stage = document.querySelector?.(".canvas-stage");
      if (stage && typeof win.MutationObserver === "function") {
        const zoomObserver = new win.MutationObserver(() => repositionActiveOverlay());
        zoomObserver.observe(stage, { attributes: true, attributeFilter: ["style"] });
      }
    }

    return {
      bind,
      isEnabled: () => enabled,
      setEnabled,
      hasSuggestion: () => activeSuggestion !== null,
      getSuggestionText: () => activeSuggestion?.text || "",
      acceptSuggestion,
      dismiss,
      getCacheSize: () => lruCache.size,
      getPromptCacheKey: () => ghostCacheKey,
      showSuggestionForTest,
    };
  }

  host.__CONSORSOFFICE_CREATE_COPILOT_GHOST__ = createCopilotGhost;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
