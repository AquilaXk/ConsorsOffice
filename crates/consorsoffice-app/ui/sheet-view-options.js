(function (host) {
  "use strict";

  // 보기 > 수식 입력줄, 보기 > 머리글 and 보기 > 눈금선 of the sheet window (PD-391, PD-444). The formula bar (name box and formula field) is a setting
  // of the window, like the spreadsheet program's: it comes back the next time a sheet window opens. The headings (the column
  // letters and row numbers) belong to a sheet, as there: each sheet keeps its own choice for as long as the window is open.
  const FORMULA_BAR_KEY = "consorsoffice.sheet.formulaBarShown";
  const MAX_HF_CHARS = 255;
  const PL_HF_FIELDS = Object.freeze([
    ["sheet-pl-hdr-left", "header", "left"],
    ["sheet-pl-hdr-center", "header", "center"],
    ["sheet-pl-hdr-right", "header", "right"],
    ["sheet-pl-ftr-left", "footer", "left"],
    ["sheet-pl-ftr-center", "footer", "center"],
    ["sheet-pl-ftr-right", "footer", "right"],
  ]);

  function readFormulaBar() {
    try {
      const storage = host.localStorage;
      const val = storage?.getItem(FORMULA_BAR_KEY);
      return val !== "0";
    } catch {
      return true;
    }
  }

  function writeFormulaBar(shown) {
    try {
      host.localStorage?.setItem(FORMULA_BAR_KEY, shown ? "1" : "0");
    } catch {
      // A page without storage keeps the choice for this window only.
    }
  }

  function createSheetViewOptions({ document, grid, getActiveSheetName, sheetHistory }) {
    let formulaBarShown = readFormulaBar();
    const headingsHidden = new Set();
    // 수식 > 수식 표시 (Ctrl+`, PD-400) belongs to a sheet like the headings; the cells draw it (`sheet-grid-text.js`).
    const formulasShown = new Set();
    // The last choice the window and the view store agreed on, for each sheet (PD-1170).
    const syncedHeadings = new Map();
    const syncedFormulas = new Map();
    const gridText = host.__CONSORSOFFICE_SHEET_GRID_TEXT__;
    // 보기 > 눈금선 (PD-444) and 보기 > 통합 문서 보기 (PD-428, PD-470) live in the sheet's view state.
    const viewState = host.__CONSORSOFFICE_SHEET_VIEW_STATE__;
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    let plBound = false;
    let rulersBuilt = false;

    function buildPageLayoutRulers() {
      if (rulersBuilt) return;
      const rh = document.getElementById("sheet-pl-ruler-h");
      const rv = document.getElementById("sheet-pl-ruler-v");
      if (!rh || !rv) return;
      rulersBuilt = true;
      for (let cm = 0; cm <= 20; cm += 1) {
        const tick = document.createElement("span");
        tick.className = "sheet-pl-ruler-tick";
        tick.textContent = String(cm);
        rh.appendChild(tick);
      }
      for (let cm = 0; cm <= 28; cm += 1) {
        const tick = document.createElement("span");
        tick.className = "sheet-pl-ruler-tick";
        tick.textContent = String(cm);
        rv.appendChild(tick);
      }
    }

    function commitInlineHf(section, slot, rawVal) {
      const sheet = getActiveSheetName();
      const protect = host.__CONSORSOFFICE_SHEET_PROTECT__;
      if (protect?.isOn?.(sheet)) {
        protect.alertBlocked?.();
        syncPageLayoutBar(sheet, true);
        return false;
      }
      const stripped = String(rawVal ?? "").replace(/[\u0000-\u001f\u007f]/g, "");
      if (stripped.length > MAX_HF_CHARS) {
        say(`머리글/바닥글은 ${MAX_HF_CHARS}자 이하여야 합니다.`);
        syncPageLayoutBar(sheet, true);
        return false;
      }
      const clean = stripped;
      const curPage = layoutApi?.pageOf?.(sheet) || {};
      const prevSection = curPage[section] || {};
      if ((prevSection[slot] || "") === clean) return false;
      const nextSection = {
        left: prevSection.left || "",
        center: prevSection.center || "",
        right: prevSection.right || "",
        [slot]: clean,
      };
      const hasAny = Boolean(nextSection.left || nextSection.center || nextSection.right);
      const nextPage = { ...curPage };
      if (hasAny) nextPage[section] = nextSection;
      else delete nextPage[section];
      const nextHf = { ...(curPage.headerFooter && typeof curPage.headerFooter === "object" && !Array.isArray(curPage.headerFooter) ? curPage.headerFooter : {}) };
      if (hasAny) {
        nextHf[section] = nextSection;
        nextHf[section + "Preset"] = "custom";
      } else {
        delete nextHf[section];
        delete nextHf[section + "Preset"];
      }
      if (Object.keys(nextHf).length > 0) nextPage.headerFooter = nextHf;
      else delete nextPage.headerFooter;
      const step = sheetHistory?.begin?.({ parts: ["sheetLayout"] });
      layoutApi?.setPage?.(sheet, nextPage);
      if (step) sheetHistory.commit(step);
      say(section === "header" ? "머리글 편집 완료" : "바닥글 편집 완료");
      return true;
    }

    function bindPageLayoutInline() {
      if (plBound) return;
      const any = document.getElementById("sheet-pl-hdr-center");
      if (!any) return;
      plBound = true;
      for (const [id, section, slot] of PL_HF_FIELDS) {
        document.getElementById(id)?.addEventListener("change", (ev) => {
          commitInlineHf(section, slot, ev.target?.value);
        });
      }
    }

    layoutApi?.onChange?.(["page"], () => {
      const sheet = getActiveSheetName();
      if ((viewState?.viewMode ? viewState.viewMode(sheet) : "normal") === "pageLayout") {
        syncPageLayoutBar(sheet, true);
      }
    });

    function say(text) {
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    function setChecked(act, on) {
      for (const el of document.querySelectorAll('.md-item[data-sheet-act="' + act + '"]')) el.setAttribute("aria-checked", on ? "true" : "false");
      for (const btn of document.querySelectorAll('[data-sheet-view-btn="' + act + '"]')) btn.setAttribute("aria-pressed", on ? "true" : "false");
    }

    function syncPageLayoutBar(sheet, active) {
      const bar = document.getElementById("sheet-page-layout-bar");
      const show = active && !document.getElementById("pane-sheet")?.hidden;
      if (bar) bar.hidden = !show;
      for (const id of ["sheet-pl-ruler-h", "sheet-pl-ruler-v", "sheet-pl-header-strip", "sheet-pl-footer-strip"]) {
        const el = document.getElementById(id);
        if (el) el.hidden = !show;
      }
      if (!show) return;
      buildPageLayoutRulers();
      bindPageLayoutInline();
      const page = layoutApi?.pageOf?.(sheet) || {};
      const paper = page.paper || "A4";
      const orient = page.orientation === "landscape" ? "가로" : "세로";
      const m = page.margins;
      const mm = (mil) => Math.round(mil * 0.0254 * 10) / 10;
      const marginText = m ? `여백 ${mm(m.top)}/${mm(m.bottom)}/${mm(m.left)}/${mm(m.right)} mm` : "여백 기본";
      const hf = page.headerFooter && typeof page.headerFooter === "object" && !Array.isArray(page.headerFooter) ? page.headerFooter : {};
      const hfSideText = (section) => {
        const side = hf[section] && typeof hf[section] === "object" ? hf[section] : page[section];
        return side?.center || side?.left || side?.right || "";
      };
      const header = hfSideText("header");
      const footer = hfSideText("footer");
      const info = document.getElementById("sheet-page-layout-info");
      if (info) {
        const parts = [`${paper} · ${orient}`, marginText];
        if (header) parts.push("머리글: " + header.slice(0, 24));
        if (footer) parts.push("바닥글: " + footer.slice(0, 24));
        info.textContent = parts.join(" · ");
      }
      for (const [id, section, slot] of PL_HF_FIELDS) {
        const input = document.getElementById(id);
        if (input && document.activeElement !== input) {
          const side = hf[section] && typeof hf[section] === "object" ? hf[section] : page[section];
          input.value = side?.[slot] || "";
        }
      }
    }

    // The headings and formula display of a sheet live in its view state, so a file opens and saves them
    // with the gridlines and the window view mode (PD-1170). A changed local choice is written out; a
    // restored view (another sheet, an opened file) is read in. Returns the display now shown.
    function syncDisplayChoice(sheet, local, stored, synced, setter) {
      const last = synced.get(sheet);
      if (last !== undefined && local !== last) {
        if (stored !== local) setter?.(sheet, local);
        synced.set(sheet, local);
        return local;
      }
      synced.set(sheet, stored);
      return stored;
    }

    function syncDisplayState(sheet) {
      const storedHeadings = viewState?.headingsShown ? viewState.headingsShown(sheet) : !headingsHidden.has(sheet);
      const headings = syncDisplayChoice(sheet, !headingsHidden.has(sheet), storedHeadings, syncedHeadings, viewState?.setHeadingsShown);
      if (headings) headingsHidden.delete(sheet);
      else headingsHidden.add(sheet);
      const storedFormulas = viewState?.formulasShown ? viewState.formulasShown(sheet) : formulasShown.has(sheet);
      const formulas = syncDisplayChoice(sheet, formulasShown.has(sheet), storedFormulas, syncedFormulas, viewState?.setFormulasShown);
      if (formulas) formulasShown.add(sheet);
      else formulasShown.delete(sheet);
      return { headings, formulas };
    }

    function setHeadingsChoice(name, shown) {
      if (shown) headingsHidden.delete(name);
      else headingsHidden.add(name);
      viewState?.setHeadingsShown?.(name, shown);
      syncedHeadings.set(name, shown);
    }

    function setFormulasChoice(name, shown) {
      if (shown) formulasShown.add(name);
      else formulasShown.delete(name);
      viewState?.setFormulasShown?.(name, shown);
      syncedFormulas.set(name, shown);
    }

    // Puts the window as the settings say; runs when the window opens and after another sheet is shown.
    function refresh() {
      const bar = document.getElementById("sheet-formula-bar");
      if (bar) bar.hidden = !formulaBarShown;
      const sheet = getActiveSheetName();
      const display = syncDisplayState(sheet);
      const headings = display.headings;
      grid.setHeadersShown(headings);
      setChecked("view-formula-bar", formulaBarShown);
      setChecked("view-headings", headings);
      const gridlines = viewState ? viewState.gridShown(sheet) : true;
      setChecked("view-gridlines", gridlines);
      const table = document.getElementById("sheet-grid");
      if (table) table.dataset.gridlines = gridlines ? "on" : "off";
      const formulas = display.formulas;
      setChecked("view-formulas", formulas);
      const mode = viewState?.viewMode ? viewState.viewMode(sheet) : "normal";
      const breakPreview = mode === "pageBreakPreview";
      const pageLayout = mode === "pageLayout";
      setChecked("view-normal", mode === "normal");
      setChecked("view-page-break-preview", breakPreview);
      setChecked("view-page-layout", pageLayout);
      const pane = document.getElementById("pane-sheet");
      if (pane) {
        pane.dataset.pageBreakPreview = breakPreview ? "on" : "";
        pane.dataset.pageLayout = pageLayout ? "on" : "";
      }
      syncPageLayoutBar(sheet, pageLayout);
      if (gridText && gridText.showsFormulas() !== formulas) {
        gridText.setShowFormulas(formulas);
        grid.repaintFormulas();
      }
      grid.layoutChanged?.();
      host.__CONSORSOFFICE_PUSH_MENU_STATE__?.();
    }

    function setMode(targetMode, label, { allowToggleOff = true } = {}) {
      const name = getActiveSheetName();
      const cur = viewState?.viewMode ? viewState.viewMode(name) : "normal";
      const next = allowToggleOff && cur === targetMode && targetMode !== "normal" ? "normal" : targetMode;
      viewState?.setViewMode?.(name, next);
      refresh();
      say(next === "normal" ? "기본 보기" : label);
      return Promise.resolve(true);
    }

    function selectMode(targetMode, label) {
      return setMode(targetMode, label, { allowToggleOff: false });
    }

    function setNormalView() {
      return setMode("normal", "기본 보기");
    }

    function togglePageBreakPreview() {
      return setMode("pageBreakPreview", "페이지 나누기 미리 보기");
    }

    function togglePageLayout() {
      return setMode("pageLayout", "페이지 레이아웃");
    }

    function toggleFormulas() {
      const name = getActiveSheetName();
      const shown = !formulasShown.has(name);
      setFormulasChoice(name, shown);
      refresh();
      say(shown ? "수식 표시" : "수식 표시 해제");
      return Promise.resolve(true);
    }

    function toggleFormulaBar() {
      formulaBarShown = !formulaBarShown;
      writeFormulaBar(formulaBarShown);
      refresh();
      say(formulaBarShown ? "수식 입력줄 표시" : "수식 입력줄 숨김");
      return Promise.resolve(true);
    }

    function toggleHeadings() {
      const name = getActiveSheetName();
      const shown = headingsHidden.has(name);
      setHeadingsChoice(name, shown);
      refresh();
      say(shown ? "머리글 표시" : "머리글 숨김");
      return Promise.resolve(true);
    }

    function toggleGridlines() {
      const name = getActiveSheetName();
      const shown = !viewState.gridShown(name);
      viewState.setGridShown(name, shown);
      refresh();
      say(shown ? "눈금선 표시" : "눈금선 숨김");
      return Promise.resolve(true);
    }

    const statusViewActions = {
      "view-normal": () => selectMode("normal", "기본 보기"),
      "view-page-layout": () => selectMode("pageLayout", "페이지 레이아웃"),
      "view-page-break-preview": () => selectMode("pageBreakPreview", "페이지 나누기 미리 보기"),
    };
    for (const btn of document.querySelectorAll("[data-sheet-view-btn]")) {
      if (btn.dataset.sheetViewBound === "1") continue;
      btn.dataset.sheetViewBound = "1";
      btn.addEventListener("click", () => {
        statusViewActions[btn.dataset.sheetViewBtn]?.();
      });
    }

    host.__CONSORSOFFICE_SHEET_VIEW_OPTIONS_LIVE__ = {
      setFormulasShown: (shown) => {
        setFormulasChoice(getActiveSheetName(), shown === true);
        refresh();
      },
      setHeadingsShown: (shown) => {
        setHeadingsChoice(getActiveSheetName(), shown !== false);
        refresh();
      },
      setFormulaBarShown: (shown) => {
        formulaBarShown = shown !== false;
        writeFormulaBar(formulaBarShown);
        refresh();
      },
      refresh,
    };

    return {
      actions: {
        "view-formula-bar": toggleFormulaBar,
        "view-headings": toggleHeadings,
        "view-gridlines": toggleGridlines,
        "view-formulas": toggleFormulas,
        "view-normal": setNormalView,
        "view-page-break-preview": togglePageBreakPreview,
        "view-page-layout": togglePageLayout,
      },
      refresh,
    };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_VIEW_OPTIONS__ = createSheetViewOptions;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
