(function (host) {
  "use strict";

  // The find / replace dialog (#find-dialog) for DOC, SHEET, SLIDE, BASE, PDF and BOARD (the embedded Hangul editor keeps
  // its own find/replace). Ctrl+F finds, Ctrl+H replaces in the reference windows and the Pages window uses Option+Command+F;
  // the Hangul window keeps the editor's Ctrl+F2. It is not modal: the page stays editable, the matches are painted with the CSS Custom Highlight API (no DOM change) when the web view has it,
  // otherwise the current match is selected. The text, the matches and the offset table live in
  // `find-core.js` and a source (`find-doc.js`, `find-sheet.js`, `find-base.js`, `module-search.js`); this file is the UI around them.

  const { buildMatcher, createFindIndex } = host.__CONSORSOFFICE_FIND_CORE__;
  const DIALOG_ID = "find-dialog";
  const KIND_OF = { DOC: "doc", HWP: "doc", SHEET: "sheet", SLIDE: "slide", BASE: "base", BOARD: "board", PDF: "pdf" };
  const FIND_ONLY_KINDS = new Set(["board", "pdf"]);
  const LAYOUT_OF = { DOC: "word", SHEET: "sheet", SLIDE: "slide", PDF: "pdf" };
  // Each reference window has its own visual button order; the buttons are reordered in the DOM so the
  // Tab order matches the left-to-right (horizontal) or top-to-bottom (vertical) layout. Hidden buttons
  // do not take part in Tab order.
  const FLOW_FOOTER_ORDER = ["highlightBtn", "clearHighlightBtn", "replaceButtons", "allBtn", "prevBtn", "nextBtn", "cancelBtn", "switchReplaceBtn"];
  const FOOTER_ORDER = {
    word: FLOW_FOOTER_ORDER,
    sheet: FLOW_FOOTER_ORDER,
    legacy: FLOW_FOOTER_ORDER,
    slide: ["highlightBtn", "clearHighlightBtn", "allBtn", "prevBtn", "nextBtn", "cancelBtn", "replaceButtons", "switchReplaceBtn"],
    pdf: ["highlightBtn", "clearHighlightBtn", "replaceButtons", "allBtn", "prevBtn", "cancelBtn", "nextBtn", "switchReplaceBtn"],
  };
  // Matches on each side of the current one that get an on-screen highlight range.
  const NEAR_WINDOW = 1000;
  const MAX_HIGHLIGHT_ALL = 2000;
  const MAX_SELECTION_QUERY = 100;
  const MSG_NO_MATCH = "일치하는 항목이 없습니다";
  const MSG_TOO_MANY = "일치 항목이 너무 많아 모두 바꾸기를 할 수 없습니다. 찾을 내용을 좁혀 주세요.";
  const MSG_HIGHLIGHT = "%d개 항목이 강조 표시되었습니다. 강조 표시를 지우려면 [강조 표시 지우기]를 선택하세요.";

  function createFindReplace(deps) {
    const { document, getActiveModule, setFeedback } = deps;
    const env = deps.env || host;
    const byId = (id) => document.getElementById(id);
    const index = createFindIndex();
    let source = null;
    let sourceModule = null;
    let matcher = { ok: true, empty: true, key: "" };
    let current = null; // the match shown (an index.at() result)
    let currentOwner = null; // the search key and index revision the current match belongs to
    let origin = null; // where the next search starts: { id, offset }
    let composing = false;
    let countTimer = null;
    let lastSearch = null; // { key, revision, result }: reuse while input blocks and options are unchanged
    let allHighlighted = false;
    let replacing = false;

    // The dialog is static markup: its elements are looked up once.
    let elements = null;
    const ui = () => (elements ??= {
      dialog: byId(DIALOG_ID), title: byId("find-dialog-title"),
      query: byId("find-query"), queryLabel: byId("find-query-label"), queryRow: byId("find-query-row"),
      replacement: byId("find-replacement"), replaceRow: byId("find-replace-row"), count: byId("find-count"), status: byId("find-status"),
      replaceLabel: byId("find-replace-row")?.querySelector("label"), replaceBtn: byId("btn-find-replace"), replaceAllBtn: byId("btn-find-replace-all"),
      tabs: byId("find-tabs"), tabFind: byId("find-tab-find"), tabReplace: byId("find-tab-replace"),
      caseRow: byId("find-opt-case-row"), caseBox: byId("find-opt-case"),
      wordRow: byId("find-opt-word-row"), wordBox: byId("find-opt-word"),
      halfRow: byId("find-opt-half-row"), spaceRow: byId("find-opt-space-row"), spaceBox: byId("find-opt-space"),
      punctRow: byId("find-opt-punct-row"), punctBox: byId("find-opt-punct"),
      optionsHeading: byId("find-options-heading"), optionsRule: byId("find-options-rule"),
      directionLabel: byId("find-direction-label"), direction: byId("find-direction"),
      sheetOptions: byId("find-sheet-options"), sheetLookin: byId("find-sheet-lookin"), sheetSearch: byId("find-sheet-search"),
      sheetRange: byId("find-sheet-range"), wholeRow: byId("find-opt-whole-row"), wholeBox: byId("find-opt-whole"),
      byteRow: byId("find-opt-byte-row"), formulaBox: byId("find-opt-formula"), workbookBox: byId("find-opt-workbook"),
      optionsToggle: byId("btn-find-options-toggle"),
      footer: byId(DIALOG_ID)?.querySelector(".find-footer"),
      highlightBtn: byId("btn-find-highlight"), clearHighlightBtn: byId("btn-find-clear-highlight"),
      replaceButtons: byId("find-replace-buttons"), prevBtn: byId("btn-find-prev"), nextBtn: byId("btn-find-next"),
      allBtn: byId("btn-find-all"), cancelBtn: byId("btn-find-cancel"), switchReplaceBtn: byId("btn-find-switch-replace"),
    });
    const isPagesDoc = () => getActiveModule() === "DOC" && byId("doc-editor")?.dataset?.eoDocFlavor === "pages";
    const isReadingMode = () => getActiveModule() === "DOC" && Boolean(byId("app")?.dataset?.docReading);
    const layoutFor = (moduleCode) => LAYOUT_OF[moduleCode] || "legacy";

    function createSource(moduleCode) {
      if (moduleCode === "DOC" || moduleCode === "HWP") return host.__CONSORSOFFICE_CREATE_DOC_FIND_SOURCE__({ root: byId("doc-editor"), document, env, withUndo });
      if (moduleCode === "BASE") return host.__CONSORSOFFICE_CREATE_BASE_FIND_SOURCE__({ getBaseStudio: deps.getBaseStudio, setFeedback });
      if (moduleCode === "SLIDE" || moduleCode === "PDF" || moduleCode === "BOARD") {
        const hooks = host.__CONSORSOFFICE_MODULE_FIND_HOOKS__ || {};
        return host.__CONSORSOFFICE_CREATE_MODULE_FIND_SOURCE__?.(moduleCode, {
          document,
          getSlideDeck: hooks.getSlideDeck,
          getSlideIndex: hooks.getSlideIndex,
          switchSlide: hooks.switchSlide,
          getSlideCanvas: () => host.__CONSORSOFFICE_SLIDE_CANVAS__,
          withUndo,
          renderSlideDeck: hooks.renderSlideDeck,
          getPdfPages: hooks.getPdfPages,
          goToPdfPage: hooks.goToPdfPage,
          getBoardStudio: () => host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.(),
        });
      }
      return host.__CONSORSOFFICE_CREATE_SHEET_FIND_SOURCE__({
        sheetDataStore: deps.sheetDataStore, getActiveSheetName: deps.getActiveSheetName,
        getActiveCellRef: deps.getActiveSheetCellRef, sheetController: deps.sheetController,
        gridUtils: host.__CONSORSOFFICE_SHEET_GRID_UTILS__, sheetHistory: deps.sheetHistory,
        computeEvaluatedSheetStore: deps.sheetStoreHelpers.computeEvaluatedSheetStore,
        isFormulaStr: deps.sheetStoreHelpers.isFormulaStr,
      });
    }

    // One undo step around a synchronous document edit; a mutation that changed nothing (only skipped blocks)
    // leaves the undo stacks alone.
    function withUndo(mutate) {
      const pre = deps.captureWorkspaceSnapshot(false);
      const result = mutate();
      if (result?.replaced === 0) return result;
      deps.saveDocState();
      deps.commitDeferredUndoSnapshot(pre);
      deps.noteActivity();
      return result;
    }

    // ---- state -> screen --------------------------------------------------------------------

    // The reference dialog's two text places: the "n / total" label in the option row and the status line under it.
    function showStatus(text, position = "") {
      const { count, status } = ui();
      count.textContent = position;
      count.hidden = position === "";
      status.textContent = text;
    }

    function totalLabel(result) {
      return result.complete ? String(result.total) : result.total + "+";
    }

    // The sheet-only options (whole cell, formula, all sheets); the document source has none.
    function sheetOptions() {
      const { wholeBox, formulaBox, workbookBox } = ui();
      return source?.kind === "sheet" ? { wholeCell: wholeBox.checked, formula: formulaBox.checked, workbook: workbookBox.checked } : {};
    }

    function readMatcher() {
      const { query, caseBox, wordBox, spaceBox, punctBox } = ui();
      return buildMatcher({
        query: query.value,
        matchCase: Boolean(caseBox.checked && !caseBox.closest("[hidden]")),
        wholeCell: sheetOptions().wholeCell,
        wholeWord: Boolean(wordBox?.checked && !wordBox.closest("[hidden]")),
        ignoreSpace: Boolean(spaceBox?.checked && !spaceBox.closest("[hidden]")),
        ignorePunct: Boolean(punctBox?.checked && !punctBox.closest("[hidden]")),
      });
    }

    // Matches around `n` for the on-screen highlight.
    function nearMatches(n) {
      const out = [];
      for (let i = Math.max(0, n - NEAR_WINDOW); i < Math.min(index.total(), n + NEAR_WINDOW + 1); i += 1) out.push(index.at(i));
      return out;
    }

    function allMatchesForShow() {
      const out = [];
      const end = Math.min(index.total(), MAX_HIGHLIGHT_ALL);
      for (let i = 0; i < end; i += 1) out.push(index.at(i));
      return out;
    }

    function clearCurrent() {
      current = null;
      currentOwner = null;
    }

    function resetSearchState() {
      clearCurrent();
      origin = null;
      lastSearch = null;
      allHighlighted = false;
      source?.clearHighlight();
    }

    function currentStillMatches() {
      if (!current) return false;
      return index.matchesInBlock(current.id).some((hit) => hit.start === current.start && hit.end === current.end);
    }

    function goTo(n, result) {
      current = n < 0 ? null : index.at(n);
      currentOwner = current && lastSearch ? { key: lastSearch.key, revision: lastSearch.revision } : null;
      if (!current) {
        source.clearHighlight();
        allHighlighted = false;
        showStatus(matcher.empty ? "" : MSG_NO_MATCH);
        return;
      }
      origin = { id: current.id, offset: current.start };
      source.show(allHighlighted ? allMatchesForShow() : nearMatches(n), current, sheetOptions());
      showStatus("", n + 1 + " / " + totalLabel(result));
    }

    // ---- search -----------------------------------------------------------------------------

    function refresh() {
      const nextMatcher = readMatcher();
      if (!nextMatcher.ok) {
        matcher = nextMatcher;
        clearCurrent();
        lastSearch = null;
        allHighlighted = false;
        source.clearHighlight();
        showStatus(matcher.error);
        return null;
      }
      const options = sheetOptions();
      source.sync(index, options);
      const optionsKey = (options.wholeCell ? "1" : "0") + (options.formula ? "1" : "0") + (options.workbook ? "1" : "0");
      const key = nextMatcher.key + "|" + optionsKey;
      const revision = index.revision();
      if (lastSearch && lastSearch.key === key && lastSearch.revision === revision && lastSearch.result.complete) {
        matcher = nextMatcher;
        return lastSearch.result;
      }
      matcher = nextMatcher;
      const result = index.search(matcher);
      lastSearch = { key, revision, result };
      if (current && (!currentOwner || currentOwner.key !== key || currentOwner.revision !== revision)) {
        if (!currentOwner || currentOwner.key !== key || !currentStillMatches()) clearCurrent();
        else currentOwner = { key, revision };
      }
      return result;
    }

    // A new query or option: the first match at or after the starting position.
    function search() {
      const result = refresh();
      if (!result) return;
      if (matcher.empty) {
        clearCurrent();
        allHighlighted = false;
        source.clearHighlight();
        return showStatus("");
      }
      goTo(index.neighbour(origin?.id, origin?.offset ?? 0, true), result);
    }

    function step(forward) {
      const result = refresh();
      if (!result || matcher.empty) return;
      const from = current ? { id: current.id, offset: forward ? current.end : current.start } : origin;
      goTo(index.neighbour(from?.id, from?.offset ?? 0, forward), result);
    }

    // ---- replacing --------------------------------------------------------------------------

    function reportReplaced({ replaced, skipped, rejected = 0, skippedLabel = "수식 셀" }) {
      const skipNote = skipped > 0 ? " (" + skippedLabel + " " + skipped + "개는 건너뜀)" : "";
      const invalidNote = rejected > 0 ? " (유효성 불일치 " + rejected + "개는 건너뜀)" : "";
      const verb = "바꿨습니다";
      const text = replaced + "개를 " + verb + skipNote + invalidNote;
      setFeedback?.(text);
      return text;
    }

    async function replaceCurrent() {
      if (replacing || isReadingMode()) return;
      const result = refresh();
      if (!result || matcher.empty) return;
      if (!current || !currentStillMatches()) return step(true);
      replacing = true;
      try {
        const value = ui().replacement.value;
        const { id, start, end } = current;
        const outcome = await source.replace([{ id, edits: [{ start, end, value }] }], sheetOptions());
        origin = { id, offset: start + value.length };
        clearCurrent();
        const next = refresh();
        goTo(next ? index.neighbour(id, origin.offset, true) : -1, next);
        if (outcome.replaced === 0) showStatus(outcome.notice || "수식 셀의 결과 값은 바꿀 수 없습니다");
      } finally {
        replacing = false;
      }
    }

    async function replaceAll() {
      if (replacing || isReadingMode()) return;
      const result = refresh();
      if (!result || matcher.empty) return;
      if (!result.complete) return showStatus(MSG_TOO_MANY);
      const replacement = ui().replacement.value;
      const plan = [];
      for (const id of index.blockIds()) {
        const found = index.matchesInBlock(id);
        if (found.length > 0) plan.push({ id, edits: found.map((m) => ({ start: m.start, end: m.end, value: replacement })) });
      }
      if (plan.length === 0) return showStatus(MSG_NO_MATCH);
      replacing = true;
      try {
        const outcome = await source.replace(plan, sheetOptions());
        clearCurrent();
        origin = null;
        const after = refresh();
        allHighlighted = false;
        source.clearHighlight();
        showStatus(reportReplaced(outcome) + (after && after.total > 0 ? " · 남은 일치 " + totalLabel(after) : ""));
      } finally {
        replacing = false;
      }
    }

    // ---- dialog -----------------------------------------------------------------------------

    function selectedQuery() {
      const text = String(env.getSelection?.()?.toString() ?? "");
      return text !== "" && text.length <= MAX_SELECTION_QUERY && !/[\r\n]/.test(text) ? text : "";
    }

    function syncSheetSelects() {
      const { sheetLookin, sheetRange, formulaBox, workbookBox } = ui();
      if (sheetLookin && formulaBox) sheetLookin.value = formulaBox.checked ? "formulas" : "values";
      if (sheetRange && workbookBox) sheetRange.value = workbookBox.checked ? "workbook" : "sheet";
    }

    function directionForward() {
      const { direction } = ui();
      return !(direction && !direction.hidden && direction.value === "up");
    }

    function setText(el, text) {
      if (el) el.textContent = text;
    }

    function applyFooterOrder(els, layout) {
      const footer = els.footer;
      if (!footer) return;
      const ordered = (FOOTER_ORDER[layout] || FOOTER_ORDER.legacy).map((key) => els[key]).filter(Boolean);
      const current = [...footer.children];
      if (ordered.length === current.length && ordered.every((node, index) => current[index] === node)) return;
      for (const node of ordered) footer.appendChild(node);
    }

    function applyMode(mode) {
      const els = ui();
      const { title, replaceLabel, replaceRow, replaceButtons, replaceBtn, replaceAllBtn, sheetOptions: optionsRow } = els;
      const layout = els.dialog.dataset.findLayout || "legacy";
      const readOnlyFind = FIND_ONLY_KINDS.has(source?.kind) || isReadingMode();
      const replacing = mode === "replace" && !readOnlyFind;
      const pages = isPagesDoc();
      els.dialog.dataset.findReplacing = replacing ? "true" : "false";
      if (layout === "sheet") title.textContent = "찾기 및 바꾸기";
      else if (layout === "slide") title.textContent = replacing ? "바꾸기" : "찾기";
      else if (layout === "pdf") title.textContent = "찾기";
      else {
        const replaceTitle = { HWP: "찾아 바꾸기", SLIDE: "바꾸기" }[getActiveModule()] || "찾기 및 바꾸기";
        title.textContent = replacing ? replaceTitle : "찾기";
      }
      if (els.queryLabel) els.queryLabel.textContent = layout === "legacy" ? "찾을 내용" : "찾을 내용:";
      if (replaceLabel) replaceLabel.textContent = layout === "legacy" ? "바꿀 내용" : "바꿀 내용:";

      const labels = {
        word: { replace: "바꾸기", replaceAll: "모두 바꾸기", next: "다음 찾기", cancel: "취소", highlight: "모두 강조 표시", clear: "강조 표시 지우기" },
        sheet: { replace: "바꾸기", replaceAll: "모두 바꾸기", next: "다음 찾기", cancel: "닫기", all: "모두 찾기" },
        slide: { replace: "바꾸기", replaceAll: "모두 바꾸기", next: "다음 찾기", cancel: "닫기", switch: "바꾸기" },
        pdf: { next: "다음 찾기", cancel: "취소" },
        legacy: { prev: "이전", next: "다음", replace: "바꾸기", replaceAll: "모두 바꾸기", cancel: "취소" },
      }[layout] || {};
      setText(els.replaceBtn, labels.replace || "바꾸기");
      setText(els.replaceAllBtn, labels.replaceAll || "모두 바꾸기");
      setText(els.nextBtn, labels.next || "다음");
      setText(els.cancelBtn, labels.cancel || "취소");
      setText(els.prevBtn, labels.prev || "이전");
      setText(els.highlightBtn, labels.highlight || "모두 강조 표시");
      setText(els.clearHighlightBtn, labels.clear || "강조 표시 지우기");
      setText(els.allBtn, labels.all || "모두 찾기");
      setText(els.switchReplaceBtn, labels.switch || "바꾸기");

      const showTabs = layout === "word" || layout === "sheet";
      if (els.tabs) els.tabs.hidden = !showTabs;
      if (els.tabFind) {
        els.tabFind.classList.toggle("active", !replacing);
        els.tabFind.setAttribute("aria-selected", String(!replacing));
      }
      if (els.tabReplace) {
        els.tabReplace.classList.toggle("active", replacing);
        els.tabReplace.setAttribute("aria-selected", String(replacing));
        els.tabReplace.disabled = readOnlyFind;
        if (readOnlyFind) els.tabReplace.setAttribute("aria-disabled", "true");
        else els.tabReplace.removeAttribute("aria-disabled");
      }
      const withOptions = layout === "word" || layout === "pdf";
      if (els.optionsHeading) els.optionsHeading.hidden = !withOptions;
      if (els.optionsRule) els.optionsRule.hidden = !withOptions;
      if (els.directionLabel) els.directionLabel.hidden = !withOptions;
      if (els.direction) els.direction.hidden = !withOptions;
      const directionRoot = els.direction?.closest?.(".custom-select");
      if (directionRoot) directionRoot.hidden = !withOptions;
      if (els.caseRow) els.caseRow.hidden = layout === "pdf";
      if (els.wordRow) els.wordRow.hidden = !(layout === "word" || layout === "slide");
      if (els.halfRow) els.halfRow.hidden = !(layout === "word" || layout === "slide");
      if (els.spaceRow) els.spaceRow.hidden = layout !== "word";
      if (els.punctRow) els.punctRow.hidden = layout !== "word";
      replaceRow.hidden = !replacing;
      replaceButtons.hidden = !replacing;
      optionsRow.hidden = source?.kind !== "sheet";
      if (els.highlightBtn) els.highlightBtn.hidden = !(layout === "word" && !replacing);
      if (els.clearHighlightBtn) els.clearHighlightBtn.hidden = !(layout === "word" && !replacing);
      if (els.allBtn) els.allBtn.hidden = !(layout === "sheet" && !replacing);
      if (els.switchReplaceBtn) els.switchReplaceBtn.hidden = !(layout === "slide" && !replacing);
      if (els.prevBtn) els.prevBtn.hidden = layout !== "legacy";
      applyFooterOrder(els, layout);
      syncSheetSelects();
    }

    function highlightAllMatches() {
      const result = refresh();
      if (!result || matcher.empty) return;
      if (result.total === 0) {
        allHighlighted = false;
        source.clearHighlight();
        return showStatus(MSG_NO_MATCH);
      }
      allHighlighted = true;
      const n = current ? index.neighbour(current.id, current.start, true) : index.neighbour(origin?.id, origin?.offset ?? 0, true);
      goTo(n, result);
      showStatus(MSG_HIGHLIGHT.replace("%d", String(Math.min(result.total, MAX_HIGHLIGHT_ALL))));
    }

    function clearHighlightMatches() {
      allHighlighted = false;
      source?.clearHighlight();
      showStatus("");
    }

    function announceAllMatches() {
      const result = refresh();
      if (!result || matcher.empty) return;
      showStatus(result.total === 0 ? MSG_NO_MATCH : totalLabel(result) + "개 찾음");
    }

    function toggleSheetOptions() {
      const els = ui();
      const collapsed = els.dialog.classList.toggle("find-sheet-collapsed");
      setText(els.optionsToggle, collapsed ? "옵션>>>" : "옵션<<<");
    }

    function ensureSource(moduleCode) {
      const kind = KIND_OF[moduleCode];
      if (source?.kind === kind && sourceModule === moduleCode) return false;
      if (countTimer !== null) {
        env.clearTimeout?.(countTimer);
        countTimer = null;
      }
      source?.dispose();
      source = createSource(moduleCode);
      sourceModule = moduleCode;
      source.watch(() => {
        if (countTimer !== null || matcher.empty) return;
        countTimer = env.setTimeout(refreshCount, 0);
      });
      return true;
    }

    // The document changed while the dialog is open: the count follows (only the changed blocks are searched again).
    function refreshCount() {
      countTimer = null;
      if (!source) return;
      const result = refresh();
      if (!result || matcher.empty) return;
      if (result.total === 0) {
        source.clearHighlight();
        showStatus(MSG_NO_MATCH);
      } else if (current && currentStillMatches()) {
        showStatus("", index.neighbour(current.id, current.start, true) + 1 + " / " + totalLabel(result));
      } else {
        showStatus(totalLabel(result) + "개 찾음");
      }
    }

    // Opens the dialog for the active module; false when the module has no find (the caller falls back).
    function open(mode) {
      const moduleCode = getActiveModule();
      if (!KIND_OF[moduleCode]) return false;
      const els = ui();
      if (!els.dialog) return false;
      const switched = ensureSource(moduleCode);
      els.dialog.dataset.findLayout = layoutFor(moduleCode);
      els.dialog.classList.remove("find-sheet-collapsed");
      setText(els.optionsToggle, "옵션<<<");
      applyMode(mode);
      const picked = moduleCode === "DOC" ? selectedQuery() : "";
      if (picked) els.query.value = picked;
      if (!els.dialog.open) {
        resetSearchState();
        origin = source.anchor(sheetOptions());
        els.dialog.show();
        document.addEventListener("keydown", onKeyCapture, true);
      } else if (switched) {
        resetSearchState();
        origin = source.anchor(sheetOptions());
      }
      source.invalidate?.();
      els.query.focus();
      els.query.select();
      search();
      return true;
    }

    function close() {
      if (ui().dialog.open) return;
      document.removeEventListener("keydown", onKeyCapture, true);
      if (countTimer !== null) {
        env.clearTimeout?.(countTimer);
        countTimer = null;
      }
      source?.dispose();
      source = null;
      sourceModule = null;
      resetSearchState();
      matcher = { ok: true, empty: true, key: "" };
    }

    // The active module changed while the dialog is open: move the source, layout and search anchor with it.
    function onModuleChanged() {
      if (!source || !ui().dialog?.open) return;
      const moduleCode = getActiveModule();
      if (sourceModule === moduleCode) return;
      if (!KIND_OF[moduleCode]) {
        ui().dialog.close();
        close();
        return;
      }
      ensureSource(moduleCode);
      const els = ui();
      els.dialog.dataset.findLayout = layoutFor(moduleCode);
      els.dialog.classList.remove("find-sheet-collapsed");
      setText(els.optionsToggle, "옵션<<<");
      applyMode(els.dialog.dataset.findReplacing === "true" ? "replace" : "find");
      resetSearchState();
      origin = source.anchor(sheetOptions());
      search();
    }

    // The active sheet changed while the dialog is open: never keep a match or offset from the previous sheet.
    // A switch that shows the current workbook match keeps it; the search already navigated there.
    function onSheetSwitched(target) {
      if (!source || source.kind !== "sheet" || !ui().dialog?.open) return;
      if (current && sheetOptions().workbook) {
        const id = String(current.id);
        const at = id.lastIndexOf("!");
        if (at >= 0 && id.slice(0, at) === target) return;
      }
      resetSearchState();
      origin = source.anchor(sheetOptions());
      search();
    }

    function bind() {
      const bindDialog = () => {
        const els = ui();
        if (!els.dialog) return;
        const rerun = () => { if (!composing) search(); };
        els.query.addEventListener("input", rerun);
        els.query.addEventListener("compositionstart", () => { composing = true; });
        els.query.addEventListener("compositionend", () => { composing = false; search(); });
        for (const box of [els.caseBox, els.wholeBox, els.formulaBox, els.workbookBox, els.wordBox, els.spaceBox, els.punctBox]) {
          box?.addEventListener("change", () => { syncSheetSelects(); search(); });
        }
        els.sheetLookin?.addEventListener("change", () => {
          if (els.formulaBox) els.formulaBox.checked = els.sheetLookin.value === "formulas";
          search();
        });
        els.sheetRange?.addEventListener("change", () => {
          if (els.workbookBox) els.workbookBox.checked = els.sheetRange.value === "workbook";
          search();
        });
        els.tabFind?.addEventListener("click", () => { applyMode("find"); search(); });
        els.tabReplace?.addEventListener("click", () => {
          if (FIND_ONLY_KINDS.has(source?.kind) || isReadingMode()) return;
          applyMode("replace");
          search();
        });
        els.optionsToggle?.addEventListener("click", toggleSheetOptions);
        els.highlightBtn?.addEventListener("click", highlightAllMatches);
        els.clearHighlightBtn?.addEventListener("click", clearHighlightMatches);
        els.allBtn?.addEventListener("click", announceAllMatches);
        els.cancelBtn?.addEventListener("click", () => els.dialog.close());
        els.switchReplaceBtn?.addEventListener("click", () => {
          applyMode("replace");
          els.query.focus();
          els.query.select();
        });
        els.nextBtn?.addEventListener("click", () => step(directionForward()));
        els.prevBtn?.addEventListener("click", () => step(false));
        els.replaceBtn?.addEventListener("click", () => void replaceCurrent().catch((err) => showStatus(err.message)));
        els.replaceAllBtn?.addEventListener("click", () => void replaceAll().catch((err) => showStatus(err.message)));
        els.dialog.addEventListener("close", close);
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("find-dialog", bindDialog, document);
      else bindDialog();
    }

    // Key handling while the dialog is open, as in the reference (`find-dialog.ts` 318-357): a document
    // capture handler. Esc closes; Enter on a button stays with the button; Enter elsewhere (not
    // composing, no modifier) goes to the next match, Shift+Enter to the previous one, and in the
    // replace field replaces; every other key inside the dialog stays there (page shortcuts such as undo do not run).
    function onKeyCapture(event) {
      const els = ui();
      const inDialog = els.dialog.contains(event.target);
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        els.dialog.close();
      } else if (inDialog && event.target.tagName === "BUTTON" && event.key === "Enter") {
        event.stopPropagation();
      } else if (event.key === "Enter" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        if (event.target === els.replacement && !event.shiftKey) void replaceCurrent().catch((err) => showStatus(err.message));
        else step(event.shiftKey ? false : directionForward());
        els.query.focus();
        els.query.select();
      } else if (inDialog) {
        event.stopPropagation();
      }
    }

    return { bind, open, close, onModuleChanged, onSheetSwitched };
  }

  host.__CONSORSOFFICE_CREATE_FIND_REPLACE__ = createFindReplace;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
