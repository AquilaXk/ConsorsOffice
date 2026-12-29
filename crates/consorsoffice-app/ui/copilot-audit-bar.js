// ConsorsOffice 코파일럿 인라인 수식 감사 바(Formula Audit Bar) 및 충돌 검토 액션 컨트롤러.
// 접근성(WCAG 2.2 AA / WAI-ARIA): `aria-hidden="true"`인 `#eo-copilot-cursor-layer` 내부에 절대 마운트하지 않고,
// 형제 top-layer 컨테이너 `#eo-copilot-review-bar-layer`에 마운트해 스크린 리더·키보드 순회를 온전히 보존한다.

(function (host) {
  "use strict";

  const REVIEW_LAYER_ID = "eo-copilot-review-bar-layer";
  const AUDIT_BAR_ID = "eo-copilot-audit-bar";
  const BAR_GAP_PX = 8;
  const VIEWPORT_PAD_PX = 8;
  const APPROX_BAR_HEIGHT = 40;
  const APPROX_BAR_WIDTH = 420;

  function formatCountLabel(count, unit) {
    const safe = Math.max(0, Math.floor(Number(count) || 0));
    const numText = safe.toLocaleString("ko-KR");
    if (unit === "paragraph" || unit === "paragraphs") return `${numText}문단`;
    if (unit === "row" || unit === "rows") return `${numText}행`;
    return `${numText}셀`;
  }

  function isElementConnected(document, el) {
    if (!el) return false;
    if (typeof el.isConnected === "boolean") return el.isConnected;
    if (typeof document?.contains === "function") return document.contains(el);
    return true;
  }

  function createFormulaAuditBar({
    document,
    win = host,
    ensureReviewLayer,
    onAccept,
    onCompareSideBySide,
    onReject,
    onResolveConflict,
  } = {}) {
    let layer = null;
    let bar = null;
    let actorEl = null;
    let formulaEl = null;
    let countEl = null;
    let warnEl = null;
    let conflictEl = null;
    let actionsEl = null;
    let visible = false;
    let currentState = null;
    let previousFocusEl = null;
    let busy = false;
    let docEscapeBound = false;

    function onDocEscapeKeydown(ev) {
      if (!visible || !ev || ev.key !== "Escape") return;
      if (bar && ev.target && bar.contains?.(ev.target)) return;
      if (typeof document?.querySelector === "function" && document.querySelector("dialog[open]")) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const isConflict = currentState?.phase === "CONFLICT_REVIEW";
      dispatchAction(isConflict ? "discard" : "reject");
    }

    function bindDocEscape() {
      if (docEscapeBound || typeof document?.addEventListener !== "function") return;
      document.addEventListener("keydown", onDocEscapeKeydown, true);
      docEscapeBound = true;
    }

    function unbindDocEscape() {
      if (!docEscapeBound || typeof document?.removeEventListener !== "function") return;
      document.removeEventListener("keydown", onDocEscapeKeydown, true);
      docEscapeBound = false;
    }

    function resolveLayer() {
      if (typeof ensureReviewLayer === "function") {
        const provided = ensureReviewLayer();
        if (provided && provided.id !== "eo-copilot-cursor-layer" && provided.getAttribute?.("aria-hidden") !== "true") {
          layer = provided;
          return layer;
        }
      }
      const existing = document?.getElementById?.(REVIEW_LAYER_ID);
      if (existing) {
        existing.removeAttribute?.("aria-hidden");
        layer = existing;
        return layer;
      }
      const created = document.createElement("div");
      created.id = REVIEW_LAYER_ID;
      created.className = "eo-copilot-review-bar-layer eo-copilot-transient";
      if (typeof created.showPopover === "function") {
        created.setAttribute("popover", "manual");
      }
      (document.body || document.documentElement)?.appendChild?.(created);
      layer = created;
      return layer;
    }

    function openLayerPopover() {
      if (!layer || typeof layer.showPopover !== "function") return;
      try {
        if (!layer.hasAttribute?.("popover")) layer.setAttribute("popover", "manual");
        layer.showPopover();
      } catch {
        layer.removeAttribute?.("popover");
      }
    }

    function closeLayerPopover() {
      if (!layer || typeof layer.hidePopover !== "function") return;
      try {
        layer.hidePopover();
      } catch {
        // 이미 닫혀 있다.
      }
    }

    function makeButton(action, label, { primary = false, kbdHint = "" } = {}) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = primary ? "eo-copilot-audit-btn eo-copilot-audit-btn--primary" : "eo-copilot-audit-btn";
      btn.dataset.auditAction = action;
      btn.disabled = busy;
      const textSpan = document.createElement("span");
      textSpan.textContent = label;
      btn.appendChild(textSpan);
      if (kbdHint) {
        const kbd = document.createElement("kbd");
        kbd.className = "eo-copilot-audit-kbd";
        kbd.textContent = kbdHint;
        btn.appendChild(kbd);
      }
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        dispatchAction(action);
      });
      return btn;
    }

    function restoreFocus() {
      const target = previousFocusEl;
      previousFocusEl = null;
      if (target && isElementConnected(document, target) && typeof target.focus === "function") {
        try {
          target.focus();
        } catch {
          // 포커스 복귀 불가 요소는 건너뛴다.
        }
      }
    }

    function dispatchAction(action) {
      if (!visible || busy) return;
      const state = currentState;
      if (action === "accept") {
        onAccept?.(state);
        return;
      }
      if (action === "compare") {
        onCompareSideBySide?.(state);
        return;
      }
      if (action === "reject") {
        hide({ restoreFocus: true });
        onReject?.(state);
        return;
      }
      if (action === "keep_mine" || action === "merge_ai") {
        onResolveConflict?.(action, state);
        return;
      }
      if (action === "discard") {
        hide({ restoreFocus: true });
        onResolveConflict?.("discard", state);
      }
    }

    // Strict WAI-ARIA keyboard rules:
    // - Tab / Shift+Tab between child buttons MUST NEVER be hijacked (preserves natural focus traversal).
    // - Tab outside the Audit Bar (e.g. sheet cell editing) is NEVER touched (listener is scoped to `bar`).
    // - Alt+Enter inside the Audit Bar accepts immediately (or Tab only when focus is on the bar container itself).
    // - Escape rejects/discards in O(1) and returns focus to the prior element.
    function onBarKeydown(ev) {
      if (!visible || !ev) return;
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        const isConflict = currentState?.phase === "CONFLICT_REVIEW";
        dispatchAction(isConflict ? "discard" : "reject");
        return;
      }
      if (ev.key === "Enter" && ev.altKey && !ev.ctrlKey && !ev.metaKey) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        const isConflict = currentState?.phase === "CONFLICT_REVIEW";
        dispatchAction(isConflict ? "merge_ai" : "accept");
        return;
      }
      if (ev.key === "Tab" && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (ev.target === bar && currentState?.phase !== "CONFLICT_REVIEW") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          dispatchAction("accept");
        }
      }
    }

    function ensureBar() {
      const hostLayer = resolveLayer();
      if (bar && bar.parentElement === hostLayer) return bar;
      const existing = hostLayer.querySelector?.(`#${AUDIT_BAR_ID}`);
      if (existing) existing.remove?.();

      bar = document.createElement("div");
      bar.id = AUDIT_BAR_ID;
      bar.className = "eo-copilot-audit-bar";
      bar.setAttribute("role", "region");
      bar.setAttribute("aria-label", "코파일럿 변경 검토");
      bar.hidden = true;

      const meta = document.createElement("div");
      meta.className = "eo-copilot-audit-meta";

      actorEl = document.createElement("span");
      actorEl.className = "eo-copilot-audit-actor";
      actorEl.textContent = "AI";

      formulaEl = document.createElement("code");
      formulaEl.className = "eo-copilot-audit-formula";

      countEl = document.createElement("span");
      countEl.className = "eo-copilot-audit-count";
      countEl.setAttribute("role", "status");
      countEl.setAttribute("aria-live", "polite");

      warnEl = document.createElement("span");
      warnEl.className = "eo-copilot-audit-warn";
      warnEl.hidden = true;

      conflictEl = document.createElement("span");
      conflictEl.className = "eo-copilot-audit-conflict";
      conflictEl.hidden = true;

      meta.appendChild(actorEl);
      meta.appendChild(formulaEl);
      meta.appendChild(countEl);
      meta.appendChild(warnEl);
      meta.appendChild(conflictEl);

      actionsEl = document.createElement("div");
      actionsEl.className = "eo-copilot-audit-actions";

      bar.appendChild(meta);
      bar.appendChild(actionsEl);
      bar.addEventListener("keydown", onBarKeydown);
      hostLayer.appendChild(bar);
      return bar;
    }

    function position(anchorRect) {
      if (!bar) return;
      const vw = Number(win?.innerWidth) || document?.documentElement?.clientWidth || 1280;
      const vh = Number(win?.innerHeight) || document?.documentElement?.clientHeight || 800;
      const measuredW = Number(bar.offsetWidth) || APPROX_BAR_WIDTH;
      const measuredH = Number(bar.offsetHeight) || APPROX_BAR_HEIGHT;
      let left = Math.round((vw - measuredW) / 2);
      let top = VIEWPORT_PAD_PX + 52;
      if (anchorRect && Number.isFinite(Number(anchorRect.left)) && Number.isFinite(Number(anchorRect.top))) {
        left = Number(anchorRect.left);
        const preferredTop = Number(anchorRect.top) - measuredH - BAR_GAP_PX;
        top = preferredTop >= VIEWPORT_PAD_PX
          ? preferredTop
          : Math.min(vh - measuredH - VIEWPORT_PAD_PX, Number(anchorRect.bottom ?? (anchorRect.top + 24)) + BAR_GAP_PX);
      }
      left = Math.max(VIEWPORT_PAD_PX, Math.min(vw - measuredW - VIEWPORT_PAD_PX, Math.round(left)));
      top = Math.max(VIEWPORT_PAD_PX, Math.min(vh - measuredH - VIEWPORT_PAD_PX, Math.round(top)));
      bar.style.setProperty("left", `${left}px`);
      bar.style.setProperty("top", `${top}px`);
    }

    function renderButtons(state) {
      if (!actionsEl) return;
      const buttons = [];
      if (state.phase === "CONFLICT_REVIEW") {
        buttons.push(makeButton("keep_mine", "내 수정 유지", { primary: true }));
        buttons.push(makeButton("merge_ai", "AI 병합 커밋"));
        buttons.push(makeButton("discard", "거절", { kbdHint: "Esc" }));
      } else {
        buttons.push(makeButton("accept", "수락", { primary: true, kbdHint: "Alt+Enter" }));
        if (state.canCompare === true) {
          buttons.push(makeButton("compare", "새 열에 나란히 비교"));
        }
        buttons.push(makeButton("reject", "거절", { kbdHint: "Esc" }));
      }
      actionsEl.replaceChildren(...buttons);
    }

    function show(state = {}) {
      ensureBar();
      if (!visible) {
        const active = document?.activeElement || null;
        if (active && (!bar || !bar.contains?.(active))) {
          previousFocusEl = active;
        }
      }
      const phase = state.phase === "CONFLICT_REVIEW" ? "CONFLICT_REVIEW" : "STAGED_REVIEW";
      const warningCount = Math.max(0, Math.floor(Number(state.warningCount) || 0));
      const conflictCount = Array.isArray(state.conflictCells) ? state.conflictCells.length : Math.max(0, Math.floor(Number(state.conflictCount) || 0));
      const formula = String(state.formula || state.rule || "").trim();
      const countText = state.countLabel || formatCountLabel(state.changedCount ?? state.totalChanged ?? 0, state.unit || "cell");

      currentState = { ...state, phase, warningCount, conflictCount, formula, countText };
      bar.dataset.phase = phase;
      actorEl.textContent = String(state.actor || "AI");
      formulaEl.textContent = formula;
      formulaEl.hidden = !formula;
      countEl.textContent = countText;
      warnEl.textContent = warningCount > 0 ? `주의 ${warningCount.toLocaleString("ko-KR")}건` : "";
      warnEl.hidden = warningCount <= 0;
      conflictEl.textContent = phase === "CONFLICT_REVIEW"
        ? (conflictCount > 0 ? `충돌 ${conflictCount.toLocaleString("ko-KR")}건` : "충돌 발생")
        : "";
      conflictEl.hidden = phase !== "CONFLICT_REVIEW";

      renderButtons(currentState);
      bar.hidden = false;
      visible = true;
      bindDocEscape();
      openLayerPopover();
      position(state.anchorRect || null);
      return bar;
    }

    function update(patch = {}) {
      if (!visible || !currentState) return show(patch);
      return show({ ...currentState, ...patch });
    }

    function setBusy(nextBusy) {
      busy = Boolean(nextBusy);
      if (!actionsEl || typeof actionsEl.querySelectorAll !== "function") return;
      for (const btn of actionsEl.querySelectorAll("button[data-audit-action]")) {
        btn.disabled = busy;
      }
    }

    function hide({ restoreFocus: shouldRestore = false } = {}) {
      unbindDocEscape();
      if (!visible && !bar) return;
      visible = false;
      currentState = null;
      if (bar) bar.hidden = true;
      closeLayerPopover();
      if (shouldRestore) restoreFocus();
    }

    function destroy() {
      hide({ restoreFocus: false });
      if (bar) {
        bar.removeEventListener?.("keydown", onBarKeydown);
        bar.remove?.();
        bar = null;
      }
    }

    return {
      show,
      update,
      position,
      setBusy,
      hide,
      destroy,
      isVisible: () => visible,
      getElement: () => bar,
      getLayer: () => layer,
      getState: () => currentState,
    };
  }

  host.__CONSORSOFFICE_COPILOT_AUDIT_BAR__ = Object.freeze({
    createFormulaAuditBar,
    REVIEW_LAYER_ID,
    AUDIT_BAR_ID,
    formatCountLabel,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
