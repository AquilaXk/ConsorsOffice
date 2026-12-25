(function (host) {
  "use strict";

  // Two-tab 단락 dialog controller (PD-494): 들여쓰기 및 간격 + 줄 및 페이지 나누기.
  // Coordinates with `doc-line-spacing.js`, `doc-table-runs.js`, `doc-runs-para.js`,
  // and `custom-select.js` using a single undo step for all changed properties.

  const TWIPS_PER_PT = 20;
  const TWIPS_PER_PX = 15;
  const TWIPS_PER_CM = 1440 / 2.54;
  const MAX_INDENT_PT = 144;
  const MAX_HANGING_PT = 72;
  const MAX_INDENT_CM = MAX_INDENT_PT * 2.54 / 72;
  const MAX_HANGING_CM = MAX_HANGING_PT * 2.54 / 72;
  const MAX_SPACING_PT = 1584;
  const DEFAULT_FIRST_LINE_PT = 10;
  const NAMED_MULTIPLES = { single: 100, oneHalf: 150, double: 200 };
  const ALIGN_VALUES = new Set(["left", "center", "right", "justify", "distribute"]);
  const TAB_KEYS = { ArrowLeft: -1, ArrowRight: 1, Home: "home", End: "end" };
  const MSG_RANGE = "값이 범위를 벗어났습니다";

  const spacingHelper = () => host.__CONSORSOFFICE_DOC_LINE_SPACING__;
  const tableRunsHelper = () => host.__CONSORSOFFICE_DOC_TABLE_RUNS__;

  function numText(raw) {
    const cleaned = String(raw ?? "").trim().replace(",", ".").replace(/\s*(cm|mm|pt)$/i, "");
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return Number.NaN;
    return Number(cleaned);
  }

  function ptText(twips) {
    return String(Math.round((twips / TWIPS_PER_PT) * 10) / 10);
  }

  function cmText(twips) {
    return String(Math.round((twips / TWIPS_PER_CM) * 100) / 100);
  }

  function readIndentTwips(blk, styleProp, dataKey) {
    if (!blk) return 0;
    const rawStyle = blk.style?.[styleProp] || "";
    const px = Number.parseFloat(String(rawStyle));
    const computed = Number.isFinite(px) && /px$/i.test(String(rawStyle).trim()) ? Math.round(px * TWIPS_PER_PX) : 0;
    const stored = Number(blk.dataset?.[dataKey]);
    if (Number.isFinite(stored) && Math.abs(stored - computed) <= 15) return stored;
    return computed;
  }

  function readBlockState(blk, runs) {
    const rawAlign = blk?.dataset?.eoAlign === "distribute" ? "distribute" : (blk?.style?.textAlign || "left");
    const align = ALIGN_VALUES.has(rawAlign) ? rawAlign : "left";
    const leftTwips = Math.max(0, readIndentTwips(blk, "paddingLeft", "eoLeftTwips"));
    const rightTwips = Math.max(0, readIndentTwips(blk, "paddingRight", "eoRightTwips"));
    const firstTwips = readIndentTwips(blk, "textIndent", "eoFirstLineTwips");
    const firstKind = firstTwips > 0 ? "firstLine" : firstTwips < 0 ? "hanging" : "none";
    const tr = tableRunsHelper();
    const beforePt = blk && tr ? tr.readSpacingPt(blk, "before") : 0;
    const afterPt = blk && tr ? tr.readSpacingPt(blk, "after") : 0;
    const ls = spacingHelper();
    const rawLine = runs.lineSpecOf(blk);
    const currentLine = rawLine.kind === "between"
      ? { kind: "multiple", value: Math.min(1000, Math.round(100 + (rawLine.value * 100) / 240)) }
      : rawLine;
    const named = currentLine.kind === "multiple"
      ? Object.keys(NAMED_MULTIPLES).find((k) => NAMED_MULTIPLES[k] === currentLine.value)
      : null;
    const outlineLevel = host.__CONSORSOFFICE_DOC_WORD_MODEL__?.outlineLevelOf?.(blk) || 0;
    const outline = outlineLevel > 0 ? String(outlineLevel) : "text";
    return {
      align,
      outline,
      leftCm: cmText(leftTwips),
      rightCm: cmText(rightTwips),
      firstKind,
      firstCm: firstTwips === 0 ? "" : cmText(Math.abs(firstTwips)),
      beforePt: String(beforePt),
      afterPt: String(afterPt),
      lineKind: named || currentLine.kind,
      lineValue: named ? "" : (ls ? ls.amountOf(currentLine.kind, currentLine.value) : "1"),
      widowControl: blk?.dataset?.eoWidow === "1",
      keepNext: blk?.dataset?.eoKeepNext === "1",
      keepLines: blk?.dataset?.eoKeepLines === "1",
      pageBreakBefore: blk?.dataset?.eoBreak === "page",
      asianRule: blk?.dataset?.eoAsianRule === "1",
      asianLatin: blk?.dataset?.eoAsianLatin === "1",
      asianHanging: blk?.dataset?.eoAsianHanging === "1",
    };
  }

  function syncSelectDisplay(selectEl) {
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(selectEl);
  }

  function focusControl(el) {
    if (!el) return;
    const trigger = el.tagName === "SELECT"
      ? el.closest?.(".custom-select")?.querySelector?.(".custom-select-trigger") || el
      : el;
    trigger.focus?.();
  }

  function createParagraphDialogController(document, getRuns) {
    const byId = (id) => document.getElementById(id);
    const els = {
      dialog: byId("doc-paragraph-dialog"),
      tabSpacing: byId("doc-para-tab-spacing"),
      tabBreaks: byId("doc-para-tab-breaks"),
      paneSpacing: byId("doc-para-pane-spacing"),
      paneBreaks: byId("doc-para-pane-breaks"),
      align: byId("doc-paragraph-align"),
      alignButtons: Array.from(document.querySelectorAll("#doc-paragraph-dialog [data-para-align]")),
      outline: byId("doc-paragraph-outline"),
      left: byId("doc-paragraph-left"),
      right: byId("doc-paragraph-right"),
      firstKind: byId("doc-paragraph-firstkind"),
      firstValue: byId("doc-paragraph-firstvalue"),
      before: byId("doc-paragraph-before"),
      after: byId("doc-paragraph-after"),
      lineKind: byId("doc-paragraph-linekind"),
      lineValue: byId("doc-paragraph-linevalue"),
      widow: byId("doc-paragraph-widow"),
      keepNext: byId("doc-paragraph-keep-next"),
      keepLines: byId("doc-paragraph-keep-lines"),
      pageBreak: byId("doc-paragraph-page-break"),
      asianRule: byId("doc-paragraph-asian-rule"),
      asianLatin: byId("doc-paragraph-asian-latin"),
      asianHanging: byId("doc-paragraph-asian-hanging"),
      status: byId("doc-paragraph-status"),
      applyBtn: byId("btn-doc-paragraph-apply"),
    };
    if (!els.dialog || !els.lineKind || !els.applyBtn) return null;

    let activeState = null;

    function syncAlignButtons() {
      const value = els.align?.value || "left";
      for (const btn of els.alignButtons) {
        const on = btn.dataset.paraAlign === value;
        btn.setAttribute("aria-pressed", String(on));
        btn.classList.toggle("active", on);
      }
    }

    function selectTab(tabName, moveFocus = false) {
      const isBreaks = tabName === "breaks";
      if (els.tabSpacing) {
        els.tabSpacing.classList.toggle("active", !isBreaks);
        els.tabSpacing.setAttribute("aria-selected", String(!isBreaks));
        els.tabSpacing.tabIndex = isBreaks ? -1 : 0;
      }
      if (els.tabBreaks) {
        els.tabBreaks.classList.toggle("active", isBreaks);
        els.tabBreaks.setAttribute("aria-selected", String(isBreaks));
        els.tabBreaks.tabIndex = isBreaks ? 0 : -1;
      }
      if (els.paneSpacing) els.paneSpacing.hidden = isBreaks;
      if (els.paneBreaks) els.paneBreaks.hidden = !isBreaks;
      if (moveFocus) (isBreaks ? els.tabBreaks : els.tabSpacing)?.focus?.();
    }

    function syncFirstLineField() {
      if (!els.firstKind || !els.firstValue) return;
      const none = els.firstKind.value === "none";
      els.firstValue.disabled = none;
      if (none) els.firstValue.value = "";
      else if (!String(els.firstValue.value || "").trim()) els.firstValue.value = cmText(DEFAULT_FIRST_LINE_PT * TWIPS_PER_PT);
    }

    function syncLineValueField() {
      const named = els.lineKind.value in NAMED_MULTIPLES;
      els.lineValue.disabled = named;
      if (named) els.lineValue.value = "";
      else if (!els.lineValue.value) els.lineValue.value = els.lineKind.value === "multiple" ? "1" : "12";
    }

    function rangeError(el, tab = "spacing") {
      selectTab(tab);
      if (els.status) els.status.textContent = MSG_RANGE;
      focusControl(el);
      return null;
    }

    function buildPatch() {
      const init = activeState || {};
      const patch = {};
      if (els.align && els.align.value !== init.align && ALIGN_VALUES.has(els.align.value)) {
        patch.align = els.align.value;
      }
      if (els.outline && els.outline.value !== init.outline && /^(?:text|[1-9])$/.test(els.outline.value)) {
        patch.outline = els.outline.value;
      }
      if (els.left && String(els.left.value) !== init.leftCm) {
        const v = numText(els.left.value || "0");
        if (!Number.isFinite(v) || v < 0 || v > MAX_INDENT_CM) return rangeError(els.left);
        patch.leftTwips = Math.round(v * TWIPS_PER_CM);
      }
      if (els.right && String(els.right.value) !== init.rightCm) {
        const v = numText(els.right.value || "0");
        if (!Number.isFinite(v) || v < 0 || v > MAX_INDENT_CM) return rangeError(els.right);
        patch.rightTwips = Math.round(v * TWIPS_PER_CM);
      }
      if (els.firstKind && els.firstValue) {
        const kindChanged = els.firstKind.value !== init.firstKind;
        const valChanged = String(els.firstValue.value) !== init.firstCm;
        if (kindChanged || valChanged) {
          if (els.firstKind.value === "none") {
            patch.firstLineTwips = 0;
          } else {
            const v = numText(els.firstValue.value);
            const cap = els.firstKind.value === "hanging" ? MAX_HANGING_CM : MAX_INDENT_CM;
            if (!Number.isFinite(v) || v < 0 || v > cap) return rangeError(els.firstValue);
            patch.firstLineTwips = (els.firstKind.value === "hanging" ? -1 : 1) * Math.round(v * TWIPS_PER_CM);
          }
        }
      }
      if (els.before && String(els.before.value) !== init.beforePt) {
        const v = numText(els.before.value || "0");
        if (!Number.isFinite(v) || v < 0 || v > MAX_SPACING_PT) return rangeError(els.before);
        patch.spaceBeforePt = v;
      }
      if (els.after && String(els.after.value) !== init.afterPt) {
        const v = numText(els.after.value || "0");
        if (!Number.isFinite(v) || v < 0 || v > MAX_SPACING_PT) return rangeError(els.after);
        patch.spaceAfterPt = v;
      }
      if (els.lineKind.value !== init.lineKind || String(els.lineValue.value) !== init.lineValue) {
        const ls = spacingHelper();
        const named = NAMED_MULTIPLES[els.lineKind.value];
        const amount = named ?? ls?.valueOf?.(els.lineKind.value, els.lineValue.value);
        if (amount === null || amount === undefined) return rangeError(els.lineValue);
        patch.lineKind = named ? "multiple" : els.lineKind.value;
        patch.lineValue = amount;
      }
      if (els.widow && els.widow.checked !== init.widowControl) patch.widowControl = els.widow.checked;
      if (els.keepNext && els.keepNext.checked !== init.keepNext) patch.keepNext = els.keepNext.checked;
      if (els.keepLines && els.keepLines.checked !== init.keepLines) patch.keepLines = els.keepLines.checked;
      if (els.pageBreak && els.pageBreak.checked !== init.pageBreakBefore) patch.pageBreakBefore = els.pageBreak.checked;
      if (els.asianRule && els.asianRule.checked !== init.asianRule) patch.asianRule = els.asianRule.checked;
      if (els.asianLatin && els.asianLatin.checked !== init.asianLatin) patch.asianLatin = els.asianLatin.checked;
      if (els.asianHanging && els.asianHanging.checked !== init.asianHanging) patch.asianHanging = els.asianHanging.checked;
      return patch;
    }

    function apply() {
      const patch = buildPatch();
      if (!patch) return;
      const runs = getRuns();
      if (Object.keys(patch).length > 0 && runs) {
        if (typeof runs.applyParagraphProps === "function") runs.applyParagraphProps(patch);
        else if (patch.lineKind) runs.setLineSpacingRule(patch.lineKind, patch.lineValue);
      }
      els.dialog.close();
    }

    const tabs = [els.tabSpacing, els.tabBreaks].filter(Boolean);
    tabs.forEach((tab, idx) => {
      tab.addEventListener("click", () => selectTab(tab.dataset.paraTab));
      tab.addEventListener("keydown", (ev) => {
        const action = TAB_KEYS[ev.key];
        if (action === undefined || tabs.length < 2) return;
        ev.preventDefault?.();
        const nextIdx = action === "home" ? 0 : action === "end" ? tabs.length - 1 : (idx + action + tabs.length) % tabs.length;
        selectTab(tabs[nextIdx].dataset.paraTab, true);
      });
    });
    for (const btn of els.alignButtons) {
      btn.addEventListener("click", () => {
        const value = btn.dataset.paraAlign;
        if (!ALIGN_VALUES.has(value) || !els.align) return;
        els.align.value = value;
        syncSelectDisplay(els.align);
        syncAlignButtons();
      });
    }
    els.align?.addEventListener("change", syncAlignButtons);
    els.firstKind?.addEventListener("change", syncFirstLineField);
    els.lineKind.addEventListener("change", syncLineValueField);
    els.applyBtn.addEventListener("click", apply);
    for (const input of [els.left, els.right, els.firstValue, els.before, els.after, els.lineValue]) {
      input?.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault?.();
        apply();
      });
    }

    return {
      open(blk, runs) {
        activeState = readBlockState(blk, runs);
        if (els.align) { els.align.value = activeState.align; syncSelectDisplay(els.align); }
        syncAlignButtons();
        if (els.outline) { els.outline.value = activeState.outline; syncSelectDisplay(els.outline); }
        if (els.left) els.left.value = activeState.leftCm;
        if (els.right) els.right.value = activeState.rightCm;
        if (els.firstKind) { els.firstKind.value = activeState.firstKind; syncSelectDisplay(els.firstKind); }
        if (els.firstValue) els.firstValue.value = activeState.firstCm;
        syncFirstLineField();
        if (els.before) els.before.value = activeState.beforePt;
        if (els.after) els.after.value = activeState.afterPt;
        els.lineKind.value = activeState.lineKind;
        syncSelectDisplay(els.lineKind);
        els.lineValue.value = activeState.lineValue;
        syncLineValueField();
        if (els.widow) els.widow.checked = activeState.widowControl;
        if (els.keepNext) els.keepNext.checked = activeState.keepNext;
        if (els.keepLines) els.keepLines.checked = activeState.keepLines;
        if (els.pageBreak) els.pageBreak.checked = activeState.pageBreakBefore;
        if (els.asianRule) els.asianRule.checked = activeState.asianRule;
        if (els.asianLatin) els.asianLatin.checked = activeState.asianLatin;
        if (els.asianHanging) els.asianHanging.checked = activeState.asianHanging;
        if (els.status) els.status.textContent = "";
        selectTab("spacing");
        els.dialog.showModal();
        const activeAlign = els.alignButtons.find((btn) => btn.getAttribute("aria-pressed") === "true");
        const focusTarget = activeAlign || (els.lineKind.value in NAMED_MULTIPLES ? els.lineKind : els.lineValue);
        if (activeAlign) activeAlign.focus?.();
        else focusControl(focusTarget);
      },
    };
  }

  let controllerDoc = null;
  let controllerInstance = null;
  let activeRuns = null;

  function openParagraphDialog(document, runs) {
    activeRuns = runs;
    if (controllerDoc !== document || !controllerInstance) {
      controllerDoc = document;
      controllerInstance = createParagraphDialogController(document, () => activeRuns);
    }
    const root = document.getElementById("doc-editor");
    const range = runs.currentRange?.();
    const block = (root && range ? host.__CONSORSOFFICE_DOC_RUNS__.blocksInRange(root, range)[0] : null)
      || runs.paragraphTargets?.()[0]
      || null;
    const current = runs.lineSpecOf(block);
    runs.showLineSpacing(
      current.kind === "multiple" ? current.value : 0,
      current.kind === "multiple" ? undefined : { kind: current.kind, twips: current.value }
    );
    controllerInstance?.open(block, runs);
  }

  host.__CONSORSOFFICE_DOC_PARAGRAPH_DIALOG__ = {
    openParagraphDialog,
    createParagraphDialogController,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
