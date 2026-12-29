// ConsorsOffice 코파일럿 인라인 수식 감사 바(Formula Audit Bar) 및 충돌 검토 액션 컨트롤러.
// 접근성(WCAG 2.2 AA / WAI-ARIA): `aria-hidden="true"`인 `#eo-copilot-cursor-layer` 내부에 절대 마운트하지 않고,
// 형제 top-layer 컨테이너 `#eo-copilot-review-bar-layer`에 마운트해 스크린 리더·키보드 순회를 온전히 보존한다.

(function (host) {
  "use strict";

  const REVIEW_LAYER_ID = "eo-copilot-review-bar-layer";
  const AUDIT_BAR_ID = "eo-copilot-audit-bar";
  const AUDIT_DRAWER_ID = "eo-copilot-audit-drawer";
  const BAR_GAP_PX = 8;
  const VIEWPORT_PAD_PX = 8;
  const APPROX_BAR_HEIGHT = 40;
  const APPROX_BAR_WIDTH = 420;
  const MAX_SAMPLE_TOP_ROWS = 5;
  const MAX_ERROR_SAMPLES = 10;

  const FORMULA_ERROR_LABELS = Object.freeze({
    "#DIV/0!": "0으로 나누기 오류",
    "#REF!": "잘못된 셀 참조",
    "#VALUE!": "잘못된 값 형식",
    "#N/A": "찾을 수 없는 값",
    "#NAME?": "알 수 없는 이름",
    "#NUM!": "잘못된 숫자 값",
    "#NULL!": "잘못된 범위 교차",
    "#SPILL!": "분산 범위 충돌",
    "#CYCLE!": "순환 참조 오류",
  });

  function describeFormulaError(rawCode) {
    const code = String(rawCode || "").trim().toUpperCase();
    return FORMULA_ERROR_LABELS[code] || "수식 오류";
  }

  function isDocEditState(state) {
    const mod = String(state?.module || state?.mod || "").trim().toUpperCase();
    const unit = String(state?.unit || "").trim().toLowerCase();
    return mod === "DOC" || unit === "paragraph" || unit === "paragraphs";
  }

  function formatCountLabel(count, unit) {
    const safe = Math.max(0, Math.floor(Number(count) || 0));
    const numText = safe.toLocaleString("ko-KR");
    if (unit === "paragraph" || unit === "paragraphs") return `${numText}문단`;
    if (unit === "row" || unit === "rows") return `${numText}행`;
    return `${numText}셀`;
  }

  function selectSampleRows(sampleDiff) {
    const list = Array.isArray(sampleDiff) ? sampleDiff.filter((item) => item && typeof item === "object") : [];
    if (list.length === 0) return [];
    if (list.length <= MAX_SAMPLE_TOP_ROWS + 1) {
      return list.map((item, idx) => ({ item, boundary: list.length > MAX_SAMPLE_TOP_ROWS && idx === list.length - 1 }));
    }
    const picked = list.slice(0, MAX_SAMPLE_TOP_ROWS).map((item) => ({ item, boundary: false }));
    picked.push({ item: list[list.length - 1], boundary: true });
    return picked;
  }

  function isElementConnected(document, el) {
    if (!el) return false;
    if (typeof el.isConnected === "boolean") return el.isConnected;
    if (typeof document?.contains === "function") return document.contains(el);
    return true;
  }

  function hasBlockingEscapeOverlay(document, target) {
    if (!document) return false;
    if (typeof document.querySelector === "function") {
      if (document.querySelector("dialog[open]")) return true;
      if (document.querySelector(".eo-copilot-popup:not([hidden])")) return true;
      if (document.querySelector("#copilot-model-menu:not([hidden])")) return true;
    }
    const inlineEditor = document.getElementById?.("sheet-inline-editor");
    if (inlineEditor) {
      const visibleInline = !inlineEditor.hidden && inlineEditor.style?.display !== "none";
      const focusedInline = document.activeElement === inlineEditor
        || target === inlineEditor
        || Boolean(inlineEditor.contains?.(target));
      if (visibleInline || focusedInline) return true;
    }
    return false;
  }

  function createFormulaAuditBar({
    document,
    win = host,
    ensureReviewLayer,
    onAccept,
    onCompareSideBySide,
    onReject,
    onResolveConflict,
    onJumpCell,
  } = {}) {
    let layer = null;
    let bar = null;
    let actorEl = null;
    let formulaEl = null;
    let countEl = null;
    let warnEl = null;
    let conflictEl = null;
    let drawerToggleBtn = null;
    let drawerEl = null;
    let errorsEl = null;
    let actionsEl = null;
    let visible = false;
    let currentState = null;
    let previousFocusEl = null;
    let busy = false;
    let drawerOpen = false;
    let docEscapeBound = false;

    function onDocEscapeKeydown(ev) {
      if (!visible || !ev || ev.key !== "Escape") return;
      if (bar && ev.target && bar.contains?.(ev.target)) return;
      if (hasBlockingEscapeOverlay(document, ev.target)) return;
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
      if (!layer) return;
      if (layer.dataset) layer.dataset.auditBarVisible = "true";
      if (typeof layer.showPopover !== "function") return;
      try {
        if (!layer.hasAttribute?.("popover")) layer.setAttribute("popover", "manual");
        layer.showPopover();
      } catch {
        layer.removeAttribute?.("popover");
      }
    }

    function closeLayerPopover() {
      if (!layer) return;
      if (layer.dataset) delete layer.dataset.auditBarVisible;
      const cameraVisible = layer.dataset?.cameraBadgeVisible === "true"
        || Boolean(layer.querySelector?.(".eo-copilot-camera-badge:not([hidden])"));
      if (cameraVisible || typeof layer.hidePopover !== "function") return;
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
    // - Alt+Enter inside the Audit Bar accepts immediately (or Enter/Tab only when focus is on the bar container itself).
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
      if (ev.key === "Enter" && !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
        if (ev.target === bar && currentState?.phase !== "CONFLICT_REVIEW" && isDocEditState(currentState)) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          dispatchAction("accept");
          return;
        }
      }
      if (ev.key === "Tab" && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (ev.target === bar && currentState?.phase !== "CONFLICT_REVIEW") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          dispatchAction("accept");
        }
      }
    }

    function setDrawerExpanded(nextOpen) {
      drawerOpen = Boolean(nextOpen);
      if (drawerToggleBtn) {
        drawerToggleBtn.setAttribute("aria-expanded", drawerOpen ? "true" : "false");
      }
      if (drawerEl) {
        drawerEl.hidden = !drawerOpen;
      }
    }

    function renderSampleDrawer(sampleDiff) {
      if (!drawerToggleBtn || !drawerEl) return;
      const rows = selectSampleRows(sampleDiff);
      if (rows.length === 0) {
        drawerToggleBtn.hidden = true;
        drawerEl.hidden = true;
        drawerEl.replaceChildren();
        drawerOpen = false;
        drawerToggleBtn.setAttribute("aria-expanded", "false");
        return;
      }
      const totalSamples = Array.isArray(sampleDiff) ? sampleDiff.length : rows.length;
      drawerToggleBtn.textContent = `표본 ${totalSamples.toLocaleString("ko-KR")}건`;
      drawerToggleBtn.hidden = false;
      drawerToggleBtn.setAttribute("aria-expanded", drawerOpen ? "true" : "false");

      const table = document.createElement("table");
      table.className = "eo-copilot-audit-sample-table";
      table.setAttribute("aria-label", "변경 표본");

      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      for (const title of ["셀", "이전", "이후"]) {
        const th = document.createElement("th");
        th.setAttribute("scope", "col");
        th.textContent = title;
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      for (const { item, boundary } of rows) {
        const tr = document.createElement("tr");
        if (boundary) tr.dataset.boundary = "true";
        const cellRef = String(item.cell || item.coord || item.ref || "").trim();
        const label = item.sheet ? `${item.sheet}!${cellRef}` : cellRef;
        const beforeText = String(item.before ?? "");
        const afterText = String(item.after ?? item.raw ?? "");
        for (const text of [label, beforeText, afterText]) {
          const td = document.createElement("td");
          td.textContent = text;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      drawerEl.replaceChildren(table);
      drawerEl.hidden = !drawerOpen;
    }

    function renderErrorSamples(state) {
      if (!errorsEl) return;
      const rawErrors = Array.isArray(state?.errorSamples) ? state.errorSamples.slice(0, MAX_ERROR_SAMPLES) : [];
      if (rawErrors.length === 0) {
        errorsEl.hidden = true;
        errorsEl.replaceChildren();
        return;
      }
      const jumpHandler = typeof state?.onJumpCell === "function" ? state.onJumpCell : onJumpCell;
      const nodes = [];
      for (const item of rawErrors) {
        if (!item || typeof item !== "object") continue;
        const sheet = String(item.sheet || state?.sheet || "").trim();
        const cell = String(item.cell || item.coord || "").trim().toUpperCase();
        const code = String(item.error || item.code || "").trim().toUpperCase();
        const label = describeFormulaError(code);
        const row = document.createElement("div");
        row.className = "eo-copilot-audit-error-item";
        row.setAttribute("role", "listitem");

        const refSpan = document.createElement("span");
        refSpan.className = "eo-copilot-audit-conflict";
        refSpan.textContent = sheet ? `${sheet}!${cell}` : cell;

        const msgSpan = document.createElement("span");
        msgSpan.className = "eo-copilot-audit-count";
        msgSpan.textContent = code ? `${code} · ${label}` : label;

        const jumpBtn = document.createElement("button");
        jumpBtn.type = "button";
        jumpBtn.className = "eo-copilot-audit-btn";
        jumpBtn.dataset.auditJumpCell = cell;
        if (sheet) jumpBtn.dataset.auditJumpSheet = sheet;
        jumpBtn.textContent = "오류 셀로 이동";
        jumpBtn.disabled = busy;
        jumpBtn.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          jumpHandler?.({ sheet, cell, coord: cell, error: code, label });
        });

        row.appendChild(refSpan);
        row.appendChild(msgSpan);
        row.appendChild(jumpBtn);
        nodes.push(row);
      }
      errorsEl.replaceChildren(...nodes);
      errorsEl.hidden = nodes.length === 0;
    }

    function ensureBar() {
      const hostLayer = resolveLayer();
      if (bar && bar.parentElement === hostLayer) return bar;
      const existing = hostLayer.querySelector?.(`#${AUDIT_BAR_ID}`);
      if (existing) existing.remove?.();

      bar = document.createElement("div");
      bar.id = AUDIT_BAR_ID;
      bar.className = "eo-copilot-audit-bar";
      bar.tabIndex = -1;
      bar.setAttribute("tabindex", "-1");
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

      drawerToggleBtn = document.createElement("button");
      drawerToggleBtn.type = "button";
      drawerToggleBtn.className = "eo-copilot-audit-btn";
      drawerToggleBtn.dataset.auditDrawerToggle = "true";
      drawerToggleBtn.setAttribute("aria-expanded", "false");
      drawerToggleBtn.setAttribute("aria-controls", AUDIT_DRAWER_ID);
      drawerToggleBtn.hidden = true;
      drawerToggleBtn.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        setDrawerExpanded(!drawerOpen);
        position(currentState?.anchorRect || null);
      });

      meta.appendChild(actorEl);
      meta.appendChild(formulaEl);
      meta.appendChild(countEl);
      meta.appendChild(warnEl);
      meta.appendChild(conflictEl);
      meta.appendChild(drawerToggleBtn);

      actionsEl = document.createElement("div");
      actionsEl.className = "eo-copilot-audit-actions";

      errorsEl = document.createElement("div");
      errorsEl.className = "eo-copilot-audit-errors";
      errorsEl.setAttribute("role", "list");
      errorsEl.setAttribute("aria-label", "수식 오류 셀");
      errorsEl.hidden = true;

      drawerEl = document.createElement("div");
      drawerEl.id = AUDIT_DRAWER_ID;
      drawerEl.className = "eo-copilot-audit-drawer";
      drawerEl.hidden = true;

      bar.appendChild(meta);
      bar.appendChild(actionsEl);
      bar.appendChild(errorsEl);
      bar.appendChild(drawerEl);
      bar.addEventListener("keydown", onBarKeydown);
      hostLayer.appendChild(bar);
      return bar;
    }

    function resolveCanvasBounds(vw) {
      let shellWidth = 0;
      const shell = document?.getElementById?.("eo-copilot-shell");
      if (shell && !shell.hidden) {
        const rectW = Number(shell.getBoundingClientRect?.().width) || 0;
        const rawW = Number(shell.offsetWidth) || rectW;
        if (rawW > 0 && rawW < vw) shellWidth = rawW;
      }
      const availW = Math.max(VIEWPORT_PAD_PX * 2 + 120, vw - shellWidth);
      let minTop = VIEWPORT_PAD_PX;
      const stage = document?.querySelector?.(".canvas-stage") || document?.getElementById?.("editor-area");
      const stageTop = Number(stage?.getBoundingClientRect?.().top) || 0;
      if (stageTop > 0) {
        minTop = Math.max(minTop, Math.ceil(stageTop) + VIEWPORT_PAD_PX);
      } else {
        const ribbonIds = ["ribbon-bar", "icon-toolbar", "style-bar"];
        let headerBottom = 0;
        for (const id of ribbonIds) {
          const el = document?.getElementById?.(id);
          if (!el || el.hidden) continue;
          const b = Number(el.getBoundingClientRect?.().bottom) || 0;
          if (b > headerBottom) headerBottom = b;
        }
        const ribbonEl = document?.querySelector?.(".ribbon-bar, .studio-menubar");
        if (ribbonEl && !ribbonEl.hidden) {
          const b = Number(ribbonEl.getBoundingClientRect?.().bottom) || 0;
          if (b > headerBottom) headerBottom = b;
        }
        if (headerBottom > 0) minTop = Math.max(minTop, Math.ceil(headerBottom) + VIEWPORT_PAD_PX);
      }
      return { availW, minTop };
    }

    function position(anchorRect) {
      if (!bar) return;
      const vw = Number(win?.innerWidth) || document?.documentElement?.clientWidth || 1280;
      const vh = Number(win?.innerHeight) || document?.documentElement?.clientHeight || 800;
      const { availW, minTop } = resolveCanvasBounds(vw);
      const measuredW = Number(bar.offsetWidth) || APPROX_BAR_WIDTH;
      const measuredH = Number(bar.offsetHeight) || APPROX_BAR_HEIGHT;
      const maxLeft = Math.max(VIEWPORT_PAD_PX, availW - measuredW - VIEWPORT_PAD_PX);
      let left = Math.round((availW - measuredW) / 2);
      let top = minTop > VIEWPORT_PAD_PX ? minTop : (VIEWPORT_PAD_PX + 96);
      if (anchorRect && Number.isFinite(Number(anchorRect.left)) && Number.isFinite(Number(anchorRect.top))) {
        left = Number(anchorRect.left);
        const preferredTop = Number(anchorRect.top) - measuredH - BAR_GAP_PX;
        top = preferredTop >= minTop
          ? preferredTop
          : Math.min(vh - measuredH - VIEWPORT_PAD_PX, Number(anchorRect.bottom ?? (anchorRect.top + 24)) + BAR_GAP_PX);
      }
      left = Math.max(VIEWPORT_PAD_PX, Math.min(maxLeft, Math.round(left)));
      top = Math.max(minTop, Math.min(Math.max(minTop, vh - measuredH - VIEWPORT_PAD_PX), Math.round(top)));
      bar.style.setProperty("left", `${left}px`);
      bar.style.setProperty("top", `${top}px`);
    }

    function focus() {
      if (!visible || !bar || typeof bar.focus !== "function") return false;
      try {
        bar.focus();
        return true;
      } catch {
        return false;
      }
    }

    function renderButtons(state) {
      if (!actionsEl) return;
      const buttons = [];
      if (state.phase === "CONFLICT_REVIEW") {
        buttons.push(makeButton("keep_mine", "내 수정 유지", { primary: true }));
        buttons.push(makeButton("merge_ai", "함께 적용"));
        buttons.push(makeButton("discard", "거절", { kbdHint: "Esc" }));
      } else if (isDocEditState(state)) {
        buttons.push(makeButton("accept", "적용", { primary: true, kbdHint: "↵" }));
        buttons.push(makeButton("reject", "되돌리기", { kbdHint: "Esc" }));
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
      const coercionCount = Array.isArray(state.coercionWarnings)
        ? state.coercionWarnings.length
        : Math.max(0, Math.floor(Number(state.coercionWarningCount) || 0));
      const conflictCount = Array.isArray(state.conflictCells)
        ? state.conflictCells.length
        : Math.max(0, Math.floor(Number(state.conflictCount) || 0));
      const formula = String(state.formula || state.rule || state.summary || "").trim();
      const unit = state.unit || (isDocEditState(state) ? "paragraph" : "cell");
      const countText = state.countLabel || formatCountLabel(state.changedCount ?? state.totalChanged ?? 0, unit);

      drawerOpen = state.sampleDrawerOpen === true;
      currentState = { ...state, phase, warningCount, coercionCount, conflictCount, formula, unit, countText };
      bar.dataset.phase = phase;
      bar.dataset.module = isDocEditState(state) ? "DOC" : String(state.module || state.mod || "SHEET");
      actorEl.textContent = String(state.actor || "AI");
      formulaEl.textContent = formula;
      formulaEl.hidden = !formula;
      countEl.textContent = countText;

      if (coercionCount > 0) {
        warnEl.textContent = `형식 변환 주의 ${coercionCount.toLocaleString("ko-KR")}건`;
        warnEl.dataset.coercionCount = String(coercionCount);
        warnEl.hidden = false;
      } else if (warningCount > 0) {
        warnEl.textContent = `주의 ${warningCount.toLocaleString("ko-KR")}건`;
        delete warnEl.dataset.coercionCount;
        warnEl.hidden = false;
      } else {
        warnEl.textContent = "";
        delete warnEl.dataset.coercionCount;
        warnEl.hidden = true;
      }

      conflictEl.textContent = phase === "CONFLICT_REVIEW"
        ? (conflictCount > 0 ? `충돌 ${conflictCount.toLocaleString("ko-KR")}건` : "충돌 발생")
        : "";
      conflictEl.hidden = phase !== "CONFLICT_REVIEW";

      renderButtons(currentState);
      renderSampleDrawer(state.sampleDiff);
      renderErrorSamples(currentState);
      bar.classList?.toggle?.("eo-copilot-preview-busy", busy);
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
      bar?.classList?.toggle?.("eo-copilot-preview-busy", busy);
      if (actionsEl && typeof actionsEl.querySelectorAll === "function") {
        for (const btn of actionsEl.querySelectorAll("button[data-audit-action]")) {
          btn.disabled = busy;
        }
      }
      if (errorsEl && typeof errorsEl.querySelectorAll === "function") {
        for (const btn of errorsEl.querySelectorAll("button[data-audit-jump-cell]")) {
          btn.disabled = busy;
        }
      }
    }

    function hide({ restoreFocus: shouldRestore = false } = {}) {
      unbindDocEscape();
      if (!visible && !bar) return;
      visible = false;
      drawerOpen = false;
      currentState = null;
      if (bar) bar.hidden = true;
      if (drawerEl) drawerEl.hidden = true;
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
      focus,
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
    AUDIT_DRAWER_ID,
    FORMULA_ERROR_LABELS,
    describeFormulaError,
    formatCountLabel,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
