(function (host) {
  "use strict";

  // Format Inspector (`#pages-inspector`), DOC/HWP/Pages UI terminology sync,
  // and visual slide-layout wireframe thumbnails inside `#slide-layout-select`.
  function createPagesUi(deps = {}) {
    const doc = deps.document || host.document;
    let inspectorOpen = true;
    let sidebarKind = "format";
    let bound = false;

    const byId = (id) => doc?.getElementById?.(id) || null;
    // The indent fields (cm, the ruler's unit) of the 레이아웃 pane and the paragraph style each one writes.
    const PX_PER_CM = 96 / 2.54;
    const INDENT_FIELDS = [
      ["pages-insp-indent-first", "textIndent"],
      ["pages-insp-indent-left", "paddingLeft"],
      ["pages-insp-indent-right", "paddingRight"],
    ];
    const selectedBlocks = () => {
      const root = byId("doc-editor");
      const range = deps.getDocRuns?.()?.currentRange?.();
      return root && range ? host.__CONSORSOFFICE_DOC_RUNS__.blocksInRange(root, range) : [];
    };
    // The list kind of a paragraph: "ordered", "bullet", "task" or "" (not a list item).
    const listKindOf = (block) => {
      if (block?.tagName !== "LI") return "";
      if (block.parentNode?.tagName === "OL") return "ordered";
      return block.parentNode?.dataset?.eoList === "task" ? "task" : "bullet";
    };
    const isPagesActive = () =>
      byId("app")?.dataset?.docFlavor === "pages";

    function triggerCmd(cmd) {
      const target =
        doc.querySelector(`.md-item[data-studio-menu-cmd="${cmd}"]:not([hidden])`) ||
        doc.querySelector(`#icon-toolbar button[data-studio-cmd="${cmd}"]:not([hidden])`) ||
        doc.querySelector(`.md-item[data-studio-menu-cmd="${cmd}"]`);
      target?.click?.();
    }

    function setBtnState(btn, on) {
      if (!btn) return;
      btn.classList[on ? "add" : "remove"]("active");
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }

    function dispatchChange(el) {
      const ev = typeof host.Event === "function" ? new host.Event("change", { bubbles: true }) : { type: "change", bubbles: true };
      el.dispatchEvent(ev);
    }

    const extras = host.__CONSORSOFFICE_CREATE_PAGES_INSPECTOR_EXTRAS__?.({
      doc,
      deps,
      byId,
      selectedBlocks,
      triggerCmd,
      setBtnState,
      syncInspectorValues: () => syncInspectorValues(),
    });
    const objectTabs = host.__CONSORSOFFICE_CREATE_PAGES_OBJECT_TABS__?.({
      doc,
      deps,
      byId,
      triggerCmd,
      switchTab: (name) => switchTab(name),
      syncContextTabs: (allowed) => syncContextTabs(allowed),
      syncInspectorValues: () => syncInspectorValues(),
    });

    const selectOptions = (sel) => Array.from(sel?.options || sel?.children || []).filter((o) => String(o.tagName || "").toUpperCase() === "OPTION");

    function mirrorSelect(srcId, dstId, opts) {
      const src = byId(srcId);
      const dst = byId(dstId);
      if (!src || !dst) return;
      const preserveCustom = Boolean(opts?.preserveCustom);
      const srcOpts = selectOptions(src);
      const allDstOpts = selectOptions(dst);
      const dstBaseOpts = preserveCustom ? allDstOpts.filter((o) => o.dataset?.eoCustomStyle !== "1") : allDstOpts;
      const same =
        srcOpts.length === dstBaseOpts.length &&
        srcOpts.every((o, i) => dstBaseOpts[i]?.value === o.value && dstBaseOpts[i]?.textContent === o.textContent);
      if (!same) {
        if (preserveCustom) {
          const firstCustom = allDstOpts.find((o) => o.dataset?.eoCustomStyle === "1") || null;
          for (const old of dstBaseOpts) old.remove();
          for (const o of srcOpts) {
            const opt = doc.createElement("option");
            opt.value = o.value;
            opt.textContent = o.textContent;
            if (firstCustom && typeof dst.insertBefore === "function") dst.insertBefore(opt, firstCustom);
            else dst.appendChild(opt);
          }
        } else {
          while (dst.firstChild) dst.removeChild(dst.firstChild);
          for (const o of srcOpts) {
            const opt = doc.createElement("option");
            opt.value = o.value;
            opt.textContent = o.textContent;
            dst.appendChild(opt);
          }
        }
      }
      if (!opts?.skipValueSync && dst.value !== src.value) dst.value = src.value;
      if (!opts?.deferSync) host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(dst, { rebuild: !same });
    }

    // 간격: the kind popup (줄, 최소, 고정, 줄 사이) and its amount, in lines for 줄 and in points for the rest.
    const LINE_AMOUNT_LIMITS = { multiple: [0.1, 5, 0.1], atLeast: [1, 1584, 1], exact: [1, 1584, 1], between: [0, 1584, 1] };
    const LINE_KIND_START = { atLeast: "16", exact: "16", between: "0" };
    const lineKinds = () => host.__CONSORSOFFICE_DOC_LINE_SPACING__;

    function syncLineSpacing(block) {
      const kindEl = byId("pages-insp-linekind");
      const amountEl = byId("pages-insp-lineamount");
      const spec = deps.getDocRuns?.()?.lineSpecOf?.(block);
      if (!kindEl || !amountEl || !spec) return;
      if (doc.activeElement !== kindEl) {
        kindEl.value = spec.kind;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(kindEl);
      }
      const [min, max, step] = LINE_AMOUNT_LIMITS[spec.kind];
      Object.assign(amountEl, { min: String(min), max: String(max), step: String(step) });
      byId("pages-insp-lineunit").hidden = spec.kind === "multiple";
      if (doc.activeElement !== amountEl) amountEl.value = lineKinds().amountOf(spec.kind, spec.value);
    }

    // 문자 간격: percent of the font size on the screen, twips in the run (the selection's size, else the 10 pt default; 11 pt in Pages).
    const DEFAULT_HALF_PT = 20;
    const sizeHalfPt = (state) => (Number.isInteger(state?.size) ? state.size : (isPagesActive() ? 22 : DEFAULT_HALF_PT));

    function syncCharSpacing(force = false) {
      const el = byId("pages-insp-spacing");
      if (!el || (!force && doc.activeElement === el)) return;
      const state = deps.getDocRuns?.()?.getState?.();
      const twips = Number.isInteger(state?.spacing) ? state.spacing : 0;
      el.value = String(Math.round((twips * 100) / (sizeHalfPt(state) * 10)));
    }

    // A value outside the field's range (the `min` and `max` of the input) is cut to it and shown cut, as the official app
    // does; text that is not a number changes nothing and the field goes back to the selection's value.
    const CHAR_SPACING_PERCENT = [-50, 500];
    const MAX_SPACING_TWIPS = 31680; // the model's largest letter spacing (`doc-runs.js`)

    function applyCharSpacing(el) {
      const runs = deps.getDocRuns?.();
      const percent = el.value.trim() === "" ? NaN : Number(el.value);
      if (!runs || !Number.isFinite(percent)) {
        syncCharSpacing(true);
        return;
      }
      const [min, max] = CHAR_SPACING_PERCENT;
      const clamped = Math.min(Math.max(Math.round(percent), min), max);
      const size = sizeHalfPt(runs.getState?.());
      const twips = Math.max(-MAX_SPACING_TWIPS, Math.min(MAX_SPACING_TWIPS, Math.round((clamped / 100) * size * 10)));
      el.value = String(Math.round((twips * 100) / (size * 10)));
      runs.applyPatch?.({ spacing: twips });
      syncInspectorValues();
    }

    // The style popup above the 서체 포맷 buttons lists the variants of the selection's font (PD-368).
    const fontStyles = host.__CONSORSOFFICE_CREATE_DOC_FONT_STYLES__?.({ systemFonts: deps.systemFonts });

    function syncFontStyle() {
      const select = byId("pages-insp-face");
      if (select && fontStyles && doc.activeElement !== select) void fontStyles.sync(select, deps.getDocRuns?.()?.getState?.());
    }

    async function applyFontStyle(select) {
      const patch = await fontStyles?.patchFor(select.dataset.eoFamily, select.value);
      if (patch) deps.getDocRuns?.()?.applyPatch?.(patch);
      syncInspectorValues();
    }

    function applyLineSpacing(kind, amountText) {
      const value = lineKinds().valueOf(kind, amountText);
      if (value !== null) deps.getDocRuns?.()?.setLineSpacingRule?.(kind, value);
      syncInspectorValues();
    }

    let cachedInspRoot = null;
    let cachedStyleBtns = null;
    let cachedScriptBtns = null;
    let cachedAlignBtns = null;
    let inspectorSyncFrame = 0;
    let pendingAutoSwitchTab = false;

    function getInspectorButtons(insp) {
      if (cachedInspRoot !== insp) {
        cachedInspRoot = insp;
        cachedStyleBtns = ["bold", "italic", "underline", "strike"].map((key) => [key, "btn-stylebar-" + key, insp.querySelector(`[data-pages-style-btn="${key}"]`)]);
        cachedScriptBtns = [["sup", "btn-stylebar-sup"], ["sub", "btn-stylebar-sub"]].map(([key, srcId]) => [key, srcId, insp.querySelector(`[data-pages-script-btn="${key}"]`)]);
        cachedAlignBtns = ["left", "center", "right", "justify"].map((mode) => [mode, insp.querySelector(`[data-pages-align-btn="${mode}"]`)]);
      }
      return { styleBtns: cachedStyleBtns, scriptBtns: cachedScriptBtns, alignBtns: cachedAlignBtns };
    }

    function syncInspectorValues(opts) {
      const insp = byId("pages-inspector");
      if (!insp || (!inspectorOpen && !opts?.force)) return;
      const hasPagesStyleSync = Boolean(host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.syncPagesStyleAndMore);
      mirrorSelect("doc-style-select", "pages-insp-style", {
        preserveCustom: true,
        deferSync: hasPagesStyleSync,
        skipValueSync: hasPagesStyleSync,
      });
      mirrorSelect("doc-font-select", "pages-insp-font");
      const sizeSrc = byId("doc-font-size-input");
      const sizeDst = byId("pages-insp-size");
      const editorEl = byId("doc-editor");
      if (isPagesActive() && !deps.getDocRuns?.()?.getState?.() && !editorEl?.style?.fontSize) {
        if (sizeSrc && doc.activeElement !== sizeSrc) sizeSrc.value = "11.0";
        const sizeBadge = byId("doc-style-size-badge");
        if (sizeBadge) sizeBadge.textContent = "11.0 pt";
        if (sizeDst && doc.activeElement !== sizeDst) sizeDst.value = "11.0";
      } else if (sizeSrc && sizeDst && doc.activeElement !== sizeDst) {
        sizeDst.value = sizeSrc.value;
      }
      const { styleBtns, scriptBtns, alignBtns } = getInspectorButtons(insp);
      for (const [, srcId, btn] of styleBtns) {
        const src = byId(srcId);
        setBtnState(btn, src?.getAttribute("aria-pressed") === "true" || src?.classList?.contains("active"));
      }
      for (const [, srcId, btn] of scriptBtns) {
        const src = byId(srcId);
        setBtnState(btn, src?.getAttribute("aria-pressed") === "true" || src?.classList?.contains("active"));
      }
      const hlBtn = byId("btn-pages-insp-highlight");
      if (hlBtn) {
        const state = deps.getDocRuns?.()?.getState?.();
        setBtnState(hlBtn, Boolean(state?.highlight));
      }
      for (const [mode, btn] of alignBtns) {
        const src = byId("btn-align-" + mode);
        setBtnState(btn, src?.classList?.contains("active"));
      }
      for (const [dstId, srcId] of [["pages-insp-space-before", "doc-space-before-input"], ["pages-insp-space-after", "doc-space-after-input"]]) {
        const src = byId(srcId);
        const dst = byId(dstId);
        if (src && dst && doc.activeElement !== dst) dst.value = src.value;
      }
      const block = selectedBlocks()[0];
      syncLineSpacing(block);
      syncCharSpacing();
      syncFontStyle();
      const listSel = byId("pages-insp-list");
      if (listSel && doc.activeElement !== listSel) {
        const kind = listKindOf(block);
        listSel.value = kind;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(listSel);
      }
      for (const [id, prop] of INDENT_FIELDS) {
        const el = byId(id);
        if (el && block && doc.activeElement !== el) el.value = String(Math.round((Number.parseInt(block.style[prop] || "0", 10) / PX_PER_CM) * 10) / 10);
      }
      extras?.syncLayoutExtras(block);
      extras?.syncMorePane();
      extras?.syncMarginSummary();
      objectTabs?.syncObjectTabs(Boolean(opts?.autoSwitchObjectTab));
      host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.syncSectionBgControl?.(doc);
      host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.syncFormatTocPane?.(doc);
      host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.syncPagesStyleAndMore?.(doc);
    }

    function scheduleInspectorSync(autoSwitchObjectTab) {
      if (!inspectorOpen) return;
      if (autoSwitchObjectTab) pendingAutoSwitchTab = true;
      if (typeof host.requestAnimationFrame !== "function") {
        const autoSwitch = pendingAutoSwitchTab;
        pendingAutoSwitchTab = false;
        syncInspectorValues({ autoSwitchObjectTab: autoSwitch });
        return;
      }
      if (inspectorSyncFrame) return;
      inspectorSyncFrame = host.requestAnimationFrame(() => {
        inspectorSyncFrame = 0;
        const autoSwitch = pendingAutoSwitchTab;
        pendingAutoSwitchTab = false;
        if (isPagesActive()) syncInspectorValues({ autoSwitchObjectTab: autoSwitch });
      });
    }

    function syncProductLabels(mod, isPages) {
      const corner = byId("ruler-corner-unit") || byId("ruler-corner");
      if (corner) corner.textContent = mod === "HWP" ? "mm" : (host.__CONSORSOFFICE_DOC_OPTIONS__?.rulerUnit?.() || "cm");
      const hwp = mod === "HWP";
      const setTitle = (id, text) => {
        const el = byId(id);
        if (el) el.textContent = text;
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      const deferTitle = (dlgId, titleId, text) => {
        if (lazy?.isPending?.(dlgId, doc)) return;
        setTitle(titleId, text);
      };
      deferTitle("doc-cell-border-dialog", "doc-cell-border-title", hwp ? "테두리 및 배경" : "테두리 및 음영");
      deferTitle("doc-table-props-dialog", "doc-table-props-title", hwp ? "표/셀 속성" : "표 속성");
      deferTitle("doc-para-border-dialog", "doc-pb-title", "테두리 및 음영");
      deferTitle("slide-fmt-dialog", "slide-fmt-dialog-title", "도형 서식");
      deferTitle("symbol-picker-dialog", "symbol-picker-title", hwp ? "문자표" : "기호");
      const btnText = (sel, lbl, title) => {
        const btn = doc.querySelector(sel);
        if (!btn) return;
        const span = btn.querySelector(".tb-label");
        if (span) span.textContent = lbl;
        btn.setAttribute("title", title);
        btn.setAttribute("aria-label", title);
      };
      const cutBtn = doc.querySelector('#icon-toolbar [data-studio-cmd="clip-cut"]');
      if (cutBtn) {
        const cutWord = hwp ? "오려 두기" : "잘라내기";
        const curTitle = cutBtn.getAttribute("title") || "";
        const paren = curTitle.includes("(") ? " " + curTitle.slice(curTitle.indexOf("(")) : "";
        btnText('#icon-toolbar [data-studio-cmd="clip-cut"]', hwp ? "오려\n두기" : "잘라\n내기", cutWord + paren);
        cutBtn.setAttribute("aria-label", cutWord);
      }
      btnText('#icon-toolbar [data-studio-cmd="mod-header"]', hwp ? "머리말" : "머리글", hwp ? "머리말" : "머리글");
      btnText('#icon-toolbar [data-studio-cmd="mod-footer"]', hwp ? "꼬리말" : "바닥글", hwp ? "꼬리말" : "바닥글");
      btnText('#icon-toolbar [data-studio-cmd="para-numbering"]', hwp ? "문단\n번호" : "번호\n매기기", hwp ? "문단 번호" : "번호 매기기");
      btnText('#icon-toolbar [data-studio-cmd="para-bullet"]', hwp ? "글머리\n표" : "글머리\n기호", hwp ? "글머리표" : "글머리 기호");
      btnText('#icon-toolbar [data-studio-cmd="mod-symbol"]', hwp ? "문자표" : "기호", hwp ? "문자표" : "기호");
      btnText(
        '#icon-toolbar [data-studio-cmd="para-shape"]',
        hwp ? "양쪽\n정렬" : "양쪽\n맞춤",
        hwp ? "양쪽 정렬" : "양쪽 맞춤",
      );
      btnText(
        '#icon-toolbar [data-studio-cmd="indent-in"]',
        hwp ? "한 수준\n증가" : "들여쓰기\n늘림",
        hwp ? "한 수준 증가" : "들여쓰기 늘림",
      );
      btnText(
        '#icon-toolbar [data-studio-cmd="indent-out"]',
        hwp ? "한 수준\n감소" : "들여쓰기\n줄임",
        hwp ? "한 수준 감소" : "들여쓰기 줄임",
      );
      btnText('#icon-toolbar #btn-toggle-ctrl-marks', hwp ? "조판\n부호" : "모든\n서식 표시", hwp ? "조판 부호 표시" : "모든 서식 표시");
      btnText(
        '#icon-toolbar #btn-toggle-para-marks',
        hwp ? "문단\n부호" : "단락\n표시",
        hwp ? "문단 부호 표시" : "단락 표시",
      );
      btnText('#icon-toolbar #btn-toggle-doc-grid', hwp ? "격자\n보기" : "눈금선", hwp ? "격자 보기" : "눈금선 보기");
      btnText('#icon-toolbar [data-studio-cmd="insert-table"]', "표", hwp ? "표 만들기" : "표 삽입");
      btnText('#icon-toolbar [data-studio-cmd="insert-image"]', "그림", "그림");
      btnText('#icon-toolbar [data-studio-cmd="insert-link"]', hwp ? "하이퍼\n링크" : "링크", hwp ? "하이퍼링크" : "링크");
      const word = mod === "DOC";
      btnText('#icon-toolbar [data-studio-cmd="mod-footnote"]', word ? "각주\n삽입" : "각주", word ? "각주 삽입" : "각주");
      btnText('#icon-toolbar [data-studio-cmd="mod-endnote"]', word ? "미주\n삽입" : "미주", word ? "미주 삽입" : "미주");
      for (const [cmd, wordText, baseText] of [
        ["mod-footnote", "각주 삽입", "각주"],
        ["mod-endnote", "미주 삽입", "미주"],
        ["doc-mod-toc", "목차", "자동 목차 생성"],
      ]) {
        for (const label of doc.querySelectorAll(`.md-item[data-studio-menu-cmd="${cmd}"] .md-label`)) label.textContent = word ? wordText : baseText;
      }
      syncPagesDialogTerms(isPages, hwp);
      const alignSuffix = hwp ? "정렬" : "맞춤";
      const justifyWord = hwp ? "양쪽 정렬" : "양쪽 맞춤";
      for (const [id, text] of [
        ["btn-align-left", `왼쪽 ${alignSuffix}`],
        ["btn-align-center", `가운데 ${alignSuffix}`],
        ["btn-align-right", `오른쪽 ${alignSuffix}`],
        ["btn-align-justify", justifyWord],
        ["btn-align-distribute", hwp ? "배분 정렬" : "균등 분할"],
      ]) {
        const el = byId(id);
        if (!el) continue;
        el.setAttribute("title", text);
        el.setAttribute("aria-label", text);
      }
      for (const [key, title] of [["bold", "굵게"], ["italic", "기울임꼴"], ["underline", "밑줄"], ["strike", "취소선"]]) {
        const el = doc.querySelector(`[data-pages-style-btn="${key}"]`);
        if (!el) continue;
        el.setAttribute("title", title);
        el.setAttribute("aria-label", title);
      }
      syncWordTerms(mod === "DOC", hwp, isPages, mod);
    }

    let latestDialogFlavor = { isPages: false, hwp: false };
    const PAGES_DIALOG_TERM_SPECS = Object.freeze([
      ["doc-font-dialog", [["#doc-font-dialog-title", "글꼴", (hwp) => (hwp ? "글자 모양" : "글꼴")]]],
      ["doc-paragraph-dialog", [["#doc-paragraph-dialog-title", "단락", (hwp) => (hwp ? "문단 모양" : "단락")]]],
      ["doc-bookmark-dialog", [
        ["#doc-bookmark-title", "책갈피", () => "책갈피"],
        ['label[for="doc-bm-name"]', "책갈피 이름(B):", () => "책갈피 이름(B):"],
      ]],
      ["doc-watermark-dialog", [["#doc-wm-title", "워터마크", () => "워터마크"]]],
      ["doc-comment-dialog", [["#doc-comment-dialog-title", "새 메모", () => "새 메모"]]],
      ["doc-para-border-dialog", [["#doc-pb-title", "테두리 및 음영", () => "테두리 및 음영"]]],
      ["doc-cell-border-dialog", [
        ["#doc-cell-border-title", "테두리 및 음영", (hwp) => (hwp ? "테두리 및 배경" : "테두리 및 음영")],
        ["#doc-cb-tab-bg", "음영", (hwp) => (hwp ? "배경" : "음영")],
      ]],
      ["doc-table-props-dialog", [["#doc-table-props-title", "표 속성", (hwp) => (hwp ? "표/셀 속성" : "표 속성")]]],
      ["doc-image-size-dialog", [["#doc-image-size-title", "그림", () => "그림"]]],
      ["slide-fmt-dialog", [["#slide-fmt-dialog-title", "도형 서식", () => "도형 서식"]]],
      ["symbol-picker-dialog", [["#symbol-picker-title", "기호", (hwp) => (hwp ? "문자표" : "기호")]]],
    ]);
    const dialogTermHooksBound = new Set();

    function applyPagesDialogTermsFor(dialogId, rows) {
      const { isPages, hwp } = latestDialogFlavor;
      for (const [selector, pagesText, baseFn] of rows) {
        const el = doc.querySelector(selector);
        if (el) el.textContent = isPages ? pagesText : baseFn(hwp);
      }
      if (dialogId === "doc-bookmark-dialog") {
        doc.querySelector("#doc-bm-list")?.setAttribute("aria-label", "책갈피 목록");
      }
      if (dialogId === "doc-cell-border-dialog") {
        const dlg = doc.getElementById("doc-cell-border-dialog");
        if (dlg) dlg.dataset.eoFlavor = isPages ? "pages" : hwp ? "hwp" : "doc";
        doc.querySelector("#doc-cell-border-dialog .dialog-tabs")?.setAttribute("aria-label", hwp ? "테두리 및 배경" : "테두리 및 음영");
      }
    }

    function syncPagesDialogTerms(isPages, hwp = false) {
      latestDialogFlavor = { isPages, hwp };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      for (const [dialogId, rows] of PAGES_DIALOG_TERM_SPECS) {
        if (lazy?.isPending?.(dialogId, doc)) {
          if (!dialogTermHooksBound.has(dialogId)) {
            dialogTermHooksBound.add(dialogId);
            lazy.onHydrate(dialogId, () => applyPagesDialogTermsFor(dialogId, rows), doc);
          }
        } else {
          applyPagesDialogTermsFor(dialogId, rows);
        }
      }
      for (const [selector, base] of [
        [".print-preview-title", "인쇄 미리 보기"],
        ["#btn-pp-print", "인쇄"],
      ]) {
        const el = doc.querySelector(selector);
        if (el) el.textContent = base;
      }
      doc.querySelector("#print-preview-pane")?.setAttribute("aria-label", "인쇄 미리 보기");
    }

    // Reference app (DOC) terms for DOC and Pages windows (PD-1097); HWP and other products keep their base words.
    function syncWordTerms(word, hwp, pages = false, mod = "") {
      const colorWord = hwp ? "글자 색" : "글꼴 색";
      const highlightWord = word ? "텍스트 강조 색" : "형광펜";
      const sizeWord = hwp ? "글자 크기" : word ? "글꼴 크기" : "글자 크기";
      const styleBar = doc.querySelector("#doc-style-bar");
      if (styleBar) styleBar.setAttribute("aria-label", "문단 및 글자 서식 도구줄");
      const styleSelect = doc.querySelector("#doc-style-select");
      if (styleSelect) styleSelect.setAttribute("aria-label", "스타일 선택");
      const fontSelect = doc.querySelector("#doc-font-select");
      if (fontSelect) fontSelect.setAttribute("aria-label", "글꼴 선택");
      const isSlide = mod === "SLIDE";
      const fitWidthWord = hwp ? "폭 맞춤" : isSlide ? "슬라이드 너비에 맞춤" : "페이지 너비";
      const fitPageWord = hwp ? "쪽 맞춤" : isSlide ? "창 크기에 맞춤" : "한 페이지";
      const isMac = /mac|iphone|ipad/i.test(String(doc.defaultView?.navigator?.userAgentData?.platform || doc.defaultView?.navigator?.platform || host.navigator?.platform || ""));
      const copilotShortcut = isMac ? "⇧⌘K" : "Ctrl+Shift+K";
      const labels = [
        ["#btn-stylebar-textcolor", `${colorWord} 적용`, colorWord],
        ["#doc-textcolor-host .sb-color-arrow", `${colorWord} 선택`],
        ["#doc-textcolor-input", `${colorWord} 선택`],
        ["#btn-stylebar-highlight", `${highlightWord} 적용`, highlightWord],
        ["#doc-highlight-host .sb-color-arrow", `${highlightWord} 선택`],
        ["#doc-highlight-input", `${highlightWord} 선택`],
        ["#doc-font-size-input", sizeWord],
        ["#btn-size-up", `${sizeWord} 크게`],
        ["#btn-size-down", `${sizeWord} 작게`],
        ["#btn-zoom-fit-width", fitWidthWord],
        ["#btn-zoom-fit-page", fitPageWord],
        // The Pages window gives ⇧⌘K to 새 메모 (PD-400), so the copilot is the toolbar button only.
        ["#btn-copilot-toggle", "코파일럿", pages ? "코파일럿" : `코파일럿 (${copilotShortcut})`],
        ['[data-hf-action="page-number"]', word || pages ? "페이지 번호 삽입" : "쪽 번호 삽입"],
        ['[data-hf-action="total-pages"]', word || pages ? "페이지 수 삽입" : "총 쪽수 삽입"],
      ];
      for (const [selector, label, title = label] of labels) {
        const el = doc.querySelector(selector);
        if (!el) continue;
        el.setAttribute("title", title);
        el.setAttribute("aria-label", label);
      }
      for (const [action, text] of [["page-number", word || pages ? "페이지 번호" : "쪽번호"], ["total-pages", word || pages ? "페이지 수" : "총쪽수"]]) {
        const label = doc.querySelector(`[data-hf-action="${action}"] .tb-label`);
        if (label) label.textContent = text;
      }
    }

    function sync(mod) {
      const app = byId("app");
      const editor = byId("doc-editor");
      const embed = app?.dataset?.hwpEmbed === "true";
      const start = app?.dataset?.windowKind === "start";
      const isPages = mod === "DOC" && !embed && !start && editor?.dataset?.eoDocFlavor === "pages";
      if (app) {
        if (isPages) app.dataset.docFlavor = "pages";
        else delete app.dataset.docFlavor;
      }
      const pagesBadge = byId("doc-pages-mode-badge");
      if (pagesBadge) pagesBadge.hidden = !isPages;
      const insp = byId("pages-inspector");
      if (insp) insp.hidden = !(isPages && inspectorOpen);
      applyToolbarCustomization(isPages);
      host.__CONSORSOFFICE_DOCKED_PANELS__?.syncRightDockOffset?.(doc);
      const toggleItem = doc.querySelector("[data-pages-inspector-toggle]");
      if (toggleItem) toggleItem.setAttribute("aria-checked", isPages && inspectorOpen ? "true" : "false");
      syncSidebarKind();
      syncProductLabels(mod, isPages);
      if (mod === "DOC" || mod === "HWP") {
        const pagesCtrl = host.__CONSORSOFFICE_DOC_PAGES__;
        const total = pagesCtrl ? pagesCtrl.pageCount() : 1;
        const current = Math.min(total, pagesCtrl ? pagesCtrl.currentPage() : 1);
        host.__CONSORSOFFICE_DOC_STATUS_TEXT__?.render?.({ document: doc, module: mod, current, total, insertMode: byId("status-insert-mode")?.textContent || "삽입" });
        const fileEl = byId("status-doc-filename");
        if (fileEl && fileEl.textContent) {
          const wantUnit = mod === "HWP" ? "쪽" : "페이지";
          fileEl.textContent = fileEl.textContent.replace(/(쪽|페이지)$/, wantUnit);
        }
      }
      if (isPages) {
        deps.getDocRuns?.()?.syncToolbar?.();
        syncInspectorValues();
      }
      host.__CONSORSOFFICE_COPILOT_INLINE__?.syncPagesBadge?.(doc, mod);
      host.__CONSORSOFFICE_TOOLBAR_SCROLL__?.refreshAll?.(doc);
    }

    function enhanceSlideLayoutPicker() {
      const root = doc?.querySelector?.('.custom-select[data-select-id="slide-layout-select"]');
      if (!root) return;
      const menu = root.querySelector(".custom-select-menu");
      if (menu) menu.classList.add("slide-layout-grid-menu");
      for (const row of root.querySelectorAll(".custom-select-option")) {
        if (row.querySelector(".slide-layout-thumb")) continue;
        const thumb = doc.createElement("span");
        thumb.className = "slide-layout-thumb";
        thumb.dataset.thumb = row.dataset.value || "blank";
        thumb.setAttribute("aria-hidden", "true");
        const boxA = doc.createElement("span");
        boxA.className = "slt-a";
        const boxB = doc.createElement("span");
        boxB.className = "slt-b";
        thumb.appendChild(boxA);
        thumb.appendChild(boxB);
        row.insertBefore(thumb, row.firstChild || null);
      }
    }

    function syncContextTabs(allowedTabs) {
      const allowed = new Set(Array.isArray(allowedTabs) && allowedTabs.length > 0 ? allowedTabs : ["style", "layout", "more"]);
      let activeVisible = null;
      let firstVisible = null;
      for (const btn of doc.querySelectorAll("#pages-format-sidebar [data-pages-tab]")) {
        const show = allowed.has(btn.dataset.pagesTab);
        btn.hidden = !show;
        if (show) {
          if (!firstVisible) firstVisible = btn.dataset.pagesTab;
          if (btn.classList.contains("active")) activeVisible = btn.dataset.pagesTab;
        }
      }
      if (!activeVisible) switchTab(firstVisible || "style");
    }

    function switchTab(tabName) {
      const btns = Array.from(doc.querySelectorAll("#pages-format-sidebar [data-pages-tab]"));
      const targetBtn = btns.find((b) => b.dataset.pagesTab === tabName);
      const nextName = targetBtn && !targetBtn.hidden
        ? tabName
        : (btns.find((b) => !b.hidden)?.dataset?.pagesTab || tabName);
      for (const btn of btns) {
        const active = btn.dataset.pagesTab === nextName;
        btn.classList[active ? "add" : "remove"]("active");
        btn.setAttribute("aria-selected", active ? "true" : "false");
        btn.tabIndex = active ? 0 : -1;
      }
      for (const pane of doc.querySelectorAll("#pages-format-sidebar [data-pages-pane]")) {
        pane.hidden = pane.dataset.pagesPane !== nextName;
      }
    }

    function showSidebar(kind, switchOnly = false) {
      if (switchOnly) {
        inspectorOpen = true;
        sidebarKind = kind;
      } else {
        inspectorOpen = !(inspectorOpen && sidebarKind === kind);
        sidebarKind = kind;
      }
      if (isPagesActive()) sync("DOC");
    }

    function switchDocSubTab(tabName) {
      for (const btn of doc.querySelectorAll("#pages-document-sidebar [data-pages-doc-tab]")) {
        const active = btn.dataset.pagesDocTab === tabName;
        btn.classList[active ? "add" : "remove"]("active");
        btn.setAttribute("aria-selected", active ? "true" : "false");
        btn.tabIndex = active ? 0 : -1;
      }
      for (const pane of doc.querySelectorAll("#pages-document-sidebar [data-pages-doc-pane]")) {
        pane.hidden = pane.dataset.pagesDocPane !== tabName;
      }
    }

    function syncSidebarKind() {
      const insp = byId("pages-inspector");
      if (insp) insp.dataset.pagesSidebar = sidebarKind;
      for (const pane of doc.querySelectorAll("[data-pages-sidebar-pane]")) pane.hidden = pane.dataset.pagesSidebarPane !== sidebarKind;
      const title = byId("pages-inspector-title");
      if (title) title.textContent = "속성";
      for (const btn of doc.querySelectorAll("[data-pages-sidebar-toggle]")) {
        btn.setAttribute("aria-pressed", inspectorOpen && btn.dataset.pagesSidebarToggle === sidebarKind ? "true" : "false");
      }
    }

    // ---- Pages toolbar: 보기 · 확대/축소 · 삽입 (PD-557, aligned to reference app wording PD-1097) ---------------
    const TOOL_ITEMS = Object.freeze({
      view: [
        ["페이지 썸네일", "view-page-thumbnails"],
        ["목차 보기", "view-pages-toc"],
        ["레이아웃 보기", "pages-layout-view"],
        ["단락 표시", "para-marks"],
        ["단어 수", "review-stats"],
      ],
      zoom: [
        ["확대", "zoom-in"],
        ["축소", "zoom-out"],
        ["한 페이지", "zoom-fit-page"],
        ["페이지 너비", "zoom-fit-width"],
        ["100%", "view-zoom"],
      ],
      insert: [
        ["표", "insert-table"],
        ["차트", "insert-chart"],
        ["텍스트 상자", "insert-textbox"],
        ["도형", "insert-shape"],
        ["그림", "insert-image"],
        ["링크", "insert-link"],
        ["책갈피…", "insert-bookmark"],
        ["날짜 및 시간…", "insert-datetime"],
        ["페이지 나누기", "doc-mod-page-break"],
        ["새 메모", "review-comment"],
      ],
    });
    let toolPopup = null;

    function closeToolPopup(restoreFocus = false) {
      if (!toolPopup) return;
      const { menu, button } = toolPopup;
      menu.hidden = true;
      button?.setAttribute("aria-expanded", "false");
      toolPopup = null;
      if (restoreFocus) button?.focus?.();
    }

    function clickPagesCommand(cmd) {
      const target =
        doc.querySelector(`.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="${cmd}"]`) ||
        doc.querySelector(`.md-item[data-studio-menu-cmd="${cmd}"]`) ||
        doc.querySelector(`#icon-toolbar [data-studio-cmd="${cmd}"]`);
      target?.click?.();
    }

    function openToolPopup(button, kind) {
      const items = TOOL_ITEMS[kind] || [];
      if (!items.length) return;
      closeToolPopup();
      let menu = byId("pages-tool-popup");
      if (!menu) {
        menu = doc.createElement("div");
        menu.id = "pages-tool-popup";
        menu.className = "eo-ribbon-popup-menu";
        menu.setAttribute("role", "menu");
        doc.body.appendChild(menu);
      }
      menu.replaceChildren();
      const cleanMenuLabel = (raw) => String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
      const menuLabel = cleanMenuLabel(button.getAttribute("aria-label")) || cleanMenuLabel(button.title) || cleanMenuLabel(button.textContent);
      if (menuLabel) menu.setAttribute("aria-label", menuLabel);
      else menu.removeAttribute("aria-label");
      for (const [label, cmd] of items) {
        const item = doc.createElement("button");
        item.type = "button";
        item.className = "eo-ribbon-popup-item";
        item.setAttribute("role", "menuitem");
        const text = doc.createElement("span");
        text.className = "md-label";
        text.textContent = label;
        item.appendChild(text);
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeToolPopup();
          clickPagesCommand(cmd);
        });
        menu.appendChild(item);
      }
      menu.hidden = false;
      const rect = host.__CONSORSOFFICE_ZOOM__?.screenRect?.(button) || button.getBoundingClientRect?.() || { left: 0, bottom: 0 };
      menu.style.position = "fixed";
      menu.style.inset = "auto";
      menu.style.margin = "0";
      menu.style.zIndex = "12000";
      menu.style.left = Math.max(0, Math.round(rect.left || 0)) + "px";
      menu.style.top = Math.round((rect.bottom || 0) + 2) + "px";
      button.setAttribute("aria-expanded", "true");
      toolPopup = { menu, button };
      (menu.querySelector(".eo-ribbon-popup-item") || menu).focus?.();
    }

    // ---- Pages 도구 막대 사용자화 (PD-399, localStorage 저장) ------------------------------------------
    const TOOLBAR_CUSTOM_KEY = "consorsoffice.pages.toolbar-custom.v1";
    const TOOLBAR_CUSTOM_DIALOG = "pages-toolbar-custom-dialog";
    const PAGES_TOOLBAR_ITEMS = Object.freeze([
      { key: "view", label: "보기", selector: '#icon-toolbar [data-pages-tool="view"]' },
      { key: "zoom", label: "확대/축소", selector: '#icon-toolbar [data-pages-tool="zoom"]' },
      { key: "insert", label: "삽입", selector: '#icon-toolbar [data-pages-tool="insert"]' },
      { key: "format", label: "서식", selector: '#icon-toolbar [data-pages-sidebar-toggle="format"]' },
      { key: "document", label: "문서", selector: '#icon-toolbar [data-pages-sidebar-toggle="document"]' },
    ]);
    const PAGES_TOOLBAR_KEYS = new Set(PAGES_TOOLBAR_ITEMS.map((item) => item.key));
    const DEFAULT_TOOLBAR_ORDER = PAGES_TOOLBAR_ITEMS.map((item) => item.key);
    let draftToolbarState = null;
    let toolbarCustomBound = false;
    let toolbarCustomPreviousFocus = null;

    function normalizeToolbarConfig(raw) {
      const order = [];
      const seen = new Set();
      if (Array.isArray(raw?.order)) {
        for (const key of raw.order) {
          if (typeof key === "string" && PAGES_TOOLBAR_KEYS.has(key) && !seen.has(key)) {
            seen.add(key);
            order.push(key);
          }
        }
      }
      for (const key of DEFAULT_TOOLBAR_ORDER) {
        if (!seen.has(key)) order.push(key);
      }
      const hidden = [];
      const hiddenSeen = new Set();
      if (Array.isArray(raw?.hidden)) {
        for (const key of raw.hidden) {
          if (typeof key === "string" && PAGES_TOOLBAR_KEYS.has(key) && !hiddenSeen.has(key)) {
            hiddenSeen.add(key);
            hidden.push(key);
          }
        }
      }
      return { order, hidden };
    }

    function loadToolbarConfig() {
      try {
        const raw = host.localStorage?.getItem?.(TOOLBAR_CUSTOM_KEY);
        if (!raw) return normalizeToolbarConfig(null);
        return normalizeToolbarConfig(JSON.parse(raw));
      } catch {
        return normalizeToolbarConfig(null);
      }
    }

    function saveToolbarConfig(config) {
      const clean = normalizeToolbarConfig(config);
      try {
        host.localStorage?.setItem?.(TOOLBAR_CUSTOM_KEY, JSON.stringify(clean));
      } catch {
        // Storage unavailable
      }
      return clean;
    }

    function applyToolbarCustomization(activePages = isPagesActive()) {
      const config = loadToolbarConfig();
      const hiddenSet = new Set(config.hidden);
      const group = doc.querySelector('#icon-toolbar .tb-group[data-kinds="PAGES"]');
      const byKey = new Map();
      for (const item of PAGES_TOOLBAR_ITEMS) {
        const btn = doc.querySelector(item.selector);
        if (btn) byKey.set(item.key, btn);
      }
      if (!activePages) {
        for (const key of DEFAULT_TOOLBAR_ORDER) {
          const btn = byKey.get(key);
          if (!btn) continue;
          if (btn.dataset.pagesCustomHidden === "1") {
            delete btn.dataset.pagesCustomHidden;
            btn.hidden = false;
          }
          if (group && btn.parentElement === group) group.appendChild(btn);
        }
        return config;
      }
      let visibleCount = 0;
      for (const key of config.order) {
        const btn = byKey.get(key);
        if (!btn) continue;
        const hide = hiddenSet.has(key);
        btn.hidden = hide;
        if (!hide) visibleCount += 1;
        if (hide) btn.dataset.pagesCustomHidden = "1";
        else delete btn.dataset.pagesCustomHidden;
        if (group && btn.parentElement === group) group.appendChild(btn);
      }
      if (group) group.hidden = visibleCount === 0;
      return config;
    }

    function restoreToolbarCustomFocus() {
      const target = toolbarCustomPreviousFocus;
      toolbarCustomPreviousFocus = null;
      if (target && typeof target.focus === "function" && target.isConnected !== false) {
        target.focus();
      }
    }

    function closeToolbarCustomizeDialog() {
      const dlg = byId(TOOLBAR_CUSTOM_DIALOG);
      if (dlg?.open && typeof dlg.close === "function") {
        dlg.close();
      }
      restoreToolbarCustomFocus();
    }

    function renderToolbarCustomList(focusTarget = null) {
      const list = byId("pages-toolbar-custom-list");
      const status = byId("pages-toolbar-custom-status");
      if (!list || !draftToolbarState) return;
      list.replaceChildren();
      const hiddenSet = new Set(draftToolbarState.hidden);
      const itemMap = new Map(PAGES_TOOLBAR_ITEMS.map((item) => [item.key, item]));
      draftToolbarState.order.forEach((key, idx) => {
        const item = itemMap.get(key);
        if (!item) return;
        const row = doc.createElement("div");
        row.className = "pages-tb-custom-row";
        row.dataset.pagesTbKey = key;

        const label = doc.createElement("label");
        label.className = "dialog-checkbox";
        const cb = doc.createElement("input");
        cb.type = "checkbox";
        cb.checked = !hiddenSet.has(key);
        cb.dataset.pagesTbVisible = key;
        cb.addEventListener("change", () => {
          const next = new Set(draftToolbarState.hidden);
          if (cb.checked) next.delete(key);
          else next.add(key);
          draftToolbarState.hidden = Array.from(next);
          if (status) status.textContent = `표시 ${draftToolbarState.order.length - draftToolbarState.hidden.length} / ${draftToolbarState.order.length}`;
        });
        const span = doc.createElement("span");
        span.textContent = item.label;
        label.appendChild(cb);
        label.appendChild(span);

        const group = doc.createElement("div");
        group.className = "dialog-btn-group";
        const upBtn = doc.createElement("button");
        upBtn.type = "button";
        upBtn.className = "dialog-btn";
        upBtn.textContent = "위로";
        upBtn.disabled = idx === 0;
        upBtn.dataset.pagesTbMove = "up";
        upBtn.setAttribute("aria-label", `${item.label} 위로 이동`);
        upBtn.addEventListener("click", () => {
          if (idx <= 0) return;
          const arr = draftToolbarState.order;
          [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
          renderToolbarCustomList({ key, direction: "up" });
        });
        const downBtn = doc.createElement("button");
        downBtn.type = "button";
        downBtn.className = "dialog-btn";
        downBtn.textContent = "아래로";
        downBtn.disabled = idx === draftToolbarState.order.length - 1;
        downBtn.dataset.pagesTbMove = "down";
        downBtn.setAttribute("aria-label", `${item.label} 아래로 이동`);
        downBtn.addEventListener("click", () => {
          if (idx >= draftToolbarState.order.length - 1) return;
          const arr = draftToolbarState.order;
          [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
          renderToolbarCustomList({ key, direction: "down" });
        });
        group.appendChild(upBtn);
        group.appendChild(downBtn);

        row.appendChild(label);
        row.appendChild(group);
        list.appendChild(row);
      });
      if (status) status.textContent = `표시 ${draftToolbarState.order.length - draftToolbarState.hidden.length} / ${draftToolbarState.order.length}`;
      if (focusTarget?.key) {
        const movedRow = list.querySelector(`.pages-tb-custom-row[data-pages-tb-key="${focusTarget.key}"]`);
        if (movedRow) {
          const preferred = movedRow.querySelector(`button[data-pages-tb-move="${focusTarget.direction}"]`);
          const opposite = movedRow.querySelector(`button[data-pages-tb-move="${focusTarget.direction === "up" ? "down" : "up"}"]`);
          const fallback = movedRow.querySelector('input[data-pages-tb-visible]');
          const nextFocus = (preferred && !preferred.disabled)
            ? preferred
            : (opposite && !opposite.disabled)
              ? opposite
              : fallback;
          nextFocus?.focus?.();
        }
      }
    }

    function bindToolbarCustomDialog() {
      if (toolbarCustomBound) return;
      const dlg = byId(TOOLBAR_CUSTOM_DIALOG);
      if (!dlg) return;
      toolbarCustomBound = true;
      byId("btn-pages-toolbar-reset")?.addEventListener("click", () => {
        draftToolbarState = normalizeToolbarConfig(null);
        renderToolbarCustomList();
      });
      byId("btn-pages-toolbar-ok")?.addEventListener("click", () => {
        if (draftToolbarState) {
          saveToolbarConfig(draftToolbarState);
          applyToolbarCustomization(isPagesActive());
        }
        closeToolbarCustomizeDialog();
      });
      for (const closer of dlg.querySelectorAll("[data-dialog-close]")) {
        closer.addEventListener("click", () => closeToolbarCustomizeDialog());
      }
      dlg.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          closeToolbarCustomizeDialog();
        }
      });
      dlg.addEventListener("close", restoreToolbarCustomFocus);
    }

    function openToolbarCustomizeDialog() {
      const dlg = byId(TOOLBAR_CUSTOM_DIALOG);
      if (!dlg) return false;
      host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.(TOOLBAR_CUSTOM_DIALOG, doc);
      bindToolbarCustomDialog();
      if (!dlg.open) {
        toolbarCustomPreviousFocus = doc.activeElement || null;
      }
      draftToolbarState = loadToolbarConfig();
      renderToolbarCustomList();
      if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
      byId("btn-pages-toolbar-ok")?.focus?.();
      return true;
    }

    let toolbarBound = false;
    function bindPagesToolbar() {
      if (toolbarBound) return;
      toolbarBound = true;
      for (const menuEl of doc.querySelectorAll("[data-pages-toolbar-customize]")) {
        menuEl.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          host.__CONSORSOFFICE_CLOSE_MENUS__?.(doc);
          openToolbarCustomizeDialog();
        });
      }
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(TOOLBAR_CUSTOM_DIALOG, bindToolbarCustomDialog, doc);
      else bindToolbarCustomDialog();
      for (const btn of doc.querySelectorAll("[data-pages-tool]")) {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          const kind = btn.dataset.pagesTool;
          if (toolPopup?.button === btn) closeToolPopup(true);
          else openToolPopup(btn, kind);
        });
      }
      doc.addEventListener("mousedown", (ev) => {
        if (!toolPopup) return;
        if (toolPopup.menu.contains(ev.target) || toolPopup.button?.contains?.(ev.target)) return;
        closeToolPopup();
      }, true);
      doc.addEventListener("keydown", (ev) => {
        if (!toolPopup) return;
        const items = [...toolPopup.menu.querySelectorAll(".eo-ribbon-popup-item")];
        const idx = items.indexOf(doc.activeElement);
        if (ev.key === "Escape") {
          ev.preventDefault?.();
          closeToolPopup(true);
        } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          ev.preventDefault?.();
          const step = ev.key === "ArrowDown" ? 1 : -1;
          items[(idx + step + items.length) % items.length]?.focus?.();
        } else if (ev.key === "Home" || ev.key === "End") {
          ev.preventDefault?.();
          (ev.key === "Home" ? items[0] : items.at(-1))?.focus?.();
        }
      });
    }

    function bind() {
      if (bound || !doc) return;
      bound = true;
      bindPagesToolbar();
      host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.bind?.(doc);
      enhanceSlideLayoutPicker();
      for (const tabBtn of doc.querySelectorAll("[data-pages-tab]")) {
        tabBtn.addEventListener("click", () => switchTab(tabBtn.dataset.pagesTab));
      }
      doc.querySelector("#pages-format-sidebar .pages-insp-tabs")?.addEventListener("keydown", (ev) => {
        const visible = Array.from(doc.querySelectorAll("#pages-format-sidebar [data-pages-tab]")).filter((b) => !b.hidden);
        if (visible.length === 0) return;
        const curIdx = Math.max(0, visible.indexOf(ev.target));
        let nextIdx = -1;
        if (ev.key === "ArrowRight") nextIdx = (curIdx + 1) % visible.length;
        else if (ev.key === "ArrowLeft") nextIdx = (curIdx - 1 + visible.length) % visible.length;
        else if (ev.key === "Home") nextIdx = 0;
        else if (ev.key === "End") nextIdx = visible.length - 1;
        if (nextIdx < 0) return;
        ev.preventDefault?.();
        const nextBtn = visible[nextIdx];
        switchTab(nextBtn.dataset.pagesTab);
        nextBtn.focus?.();
      });
      for (const btn of doc.querySelectorAll("[data-pages-sidebar-toggle]")) {
        btn.addEventListener("click", () => showSidebar(btn.dataset.pagesSidebarToggle, btn.dataset.pagesModeSwitch === "1"));
      }
      for (const btn of doc.querySelectorAll("#pages-document-sidebar [data-pages-doc-tab]")) {
        btn.addEventListener("click", () => switchDocSubTab(btn.dataset.pagesDocTab));
      }
      byId("btn-pages-insp-highlight")?.addEventListener("click", () => {
        deps.getDocRuns?.()?.toggleColor?.("highlight");
        syncInspectorValues();
      });
      byId("btn-pages-insp-style-update")?.addEventListener("click", () => {
        const editor = byId("doc-editor");
        const runs = deps.getDocRuns?.();
        const styleName = byId("pages-insp-style")?.value || "표준";
        const fb = byId("status-command-feedback");
        if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) return;
        const block = selectedBlocks()[0];
        if (!editor || !runs || !block) {
          if (fb) fb.textContent = "업데이트할 단락 안에 커서를 놓으세요";
          return;
        }
        const state = runs.getState?.() || {};
        const stylesApi = host.__CONSORSOFFICE_DOC_STYLES__;
        const metaApi = host.__CONSORSOFFICE_SAVE_DOC_META__;
        const docRunsLib = host.__CONSORSOFFICE_DOC_RUNS__;
        const MIXED = docRunsLib?.MIXED || "mixed";
        const allCustom = stylesApi?.stylesOf?.(editor) ?? [];
        const customIdx = allCustom.findIndex((s) => s.name === styleName);
        const align = block?.dataset?.eoAlign === "distribute" ? "distribute" : (block.style?.textAlign || "");
        const patch = {};
        if (typeof state.font === "string" && state.font && state.font !== MIXED) patch.font = state.font;
        if (Number.isInteger(state.size) && state.size > 0) patch.size = state.size;
        if (state.bold === true) patch.bold = true;
        else if (state.bold === false) patch.bold = false;
        if (state.italic === true) patch.italic = true;
        else if (state.italic === false) patch.italic = false;
        if (state.underline === true) patch.underline = true;
        else if (state.underline === false) patch.underline = false;
        if (state.strike === true) patch.strike = true;
        else if (state.strike === false) patch.strike = false;
        const normColor = state.color && state.color !== MIXED ? docRunsLib?.normalizeColor?.(state.color) : null;
        if (normColor) patch.color = normColor;
        else if (state.color !== MIXED) patch.color = null;
        if (customIdx >= 0 && metaApi?.readWordMeta && metaApi?.packWordMeta) {
          const nextDef = { ...allCustom[customIdx] };
          if (patch.font) nextDef.font = patch.font;
          if (patch.size) nextDef.sizeHalfPt = patch.size;
          if (patch.bold === true) nextDef.bold = true;
          else if (patch.bold === false) delete nextDef.bold;
          if (patch.italic === true) nextDef.italic = true;
          else if (patch.italic === false) delete nextDef.italic;
          if (patch.underline === true) nextDef.underline = true;
          else if (patch.underline === false) delete nextDef.underline;
          if (normColor) nextDef.color = normColor;
          else if (patch.color === null) delete nextDef.color;
          if (["left", "center", "right", "justify", "distribute"].includes(align)) nextDef.align = align;
          const nextAll = allCustom.map((s, i) => (i === customIdx ? nextDef : s));
          runs.withUndo(() => {
            const settings = metaApi.readWordMeta(editor.dataset.eoWordMeta);
            settings.styles = nextAll;
            const packed = metaApi.packWordMeta(settings);
            if (packed) editor.dataset.eoWordMeta = packed;
            const targets = Array.from(editor.querySelectorAll("[data-eo-style]")).filter((el) => el.dataset.eoStyle === styleName);
            for (const t of targets) {
              if (nextDef.align === "distribute") {
                t.style.textAlign = "justify";
                t.style.textAlignLast = "justify";
                t.dataset.eoAlign = "distribute";
              } else if (nextDef.align) {
                t.style.textAlign = nextDef.align;
                t.style.textAlignLast = "";
                delete t.dataset.eoAlign;
              }
              if (block.style?.lineHeight) t.style.lineHeight = block.style.lineHeight;
              if (docRunsLib?.applyFormat && Object.keys(patch).length > 0 && t.textContent !== "") {
                const r = doc.createRange();
                r.setStart(t, 0);
                r.setEnd(t, t.childNodes.length);
                docRunsLib.applyFormat(editor, r, patch);
              }
            }
            return { changed: true };
          });
        } else {
          const headingMatch = /^제목\s*([1-6])$/.exec(styleName);
          const tagMatch = headingMatch ? "H" + headingMatch[1] : "P";
          const targets = Array.from(host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.flowBlocks?.(editor) || editor.children || []).filter((el) => {
            if (!el.tagName || el.dataset?.eoHf !== undefined || el.dataset?.eoNotes !== undefined || el.dataset?.eoComments !== undefined) return false;
            return headingMatch ? el.tagName === tagMatch : el.tagName === "P" && !el.dataset?.eoStyle;
          });
          if (targets.length > 0 && docRunsLib?.applyFormat) {
            runs.withUndo(() => {
              for (const t of targets) {
                if (align === "distribute") {
                  t.style.textAlign = "justify";
                  t.style.textAlignLast = "justify";
                  t.dataset.eoAlign = "distribute";
                } else if (["left", "center", "right", "justify"].includes(align)) {
                  t.style.textAlign = align;
                  t.style.textAlignLast = "";
                  delete t.dataset.eoAlign;
                }
                if (block.style?.lineHeight) t.style.lineHeight = block.style.lineHeight;
                if (Object.keys(patch).length > 0 && t.textContent !== "") {
                  const r = doc.createRange();
                  r.setStart(t, 0);
                  r.setEnd(t, t.childNodes.length);
                  docRunsLib.applyFormat(editor, r, patch);
                }
              }
              return { changed: true };
            });
          }
        }
        if (fb) fb.textContent = `단락 스타일 업데이트됨: ${styleName}`;
        syncInspectorValues();
      });
      byId("btn-pages-inspector-close")?.addEventListener("click", () => {
        inspectorOpen = false;
        if (isPagesActive()) sync("DOC");
      });
      doc.querySelector("[data-pages-inspector-toggle]")?.addEventListener("click", () => {
        inspectorOpen = !inspectorOpen;
        if (isPagesActive()) sync("DOC");
      });
      byId("pages-insp-textcolor")?.addEventListener("change", (ev) => {
        deps.getDocRuns?.()?.setColor?.("color", ev.target.value);
        syncInspectorValues();
      });
      byId("pages-insp-list")?.addEventListener("change", (ev) => {
        const runs = deps.getDocRuns?.();
        const now = listKindOf(selectedBlocks()[0]);
        const want = ev.target.value;
        if (runs && want !== now) {
          if (want) runs.toggleList(want);
          else runs.clearList();
        }
        syncInspectorValues();
      });
      for (const [id, which] of [["pages-insp-space-before", "before"], ["pages-insp-space-after", "after"]]) {
        byId(id)?.addEventListener("change", (ev) => {
          deps.getDocRuns?.()?.setSpacing?.(which, ev.target.value);
          syncInspectorValues();
        });
      }
      for (const [id, prop] of INDENT_FIELDS) {
        byId(id)?.addEventListener("change", (ev) => {
          const runs = deps.getDocRuns?.();
          const px = Number(ev.target.value) * PX_PER_CM;
          if (runs && Number.isFinite(px)) runs.withUndo(() => ({ changed: runs.setBlockIndent(prop, px) > 0 }));
          syncInspectorValues();
        });
      }
      for (const btn of doc.querySelectorAll("[data-pages-indent-btn]")) {
        btn.addEventListener("click", () => {
          triggerCmd(btn.dataset.pagesIndentBtn);
          syncInspectorValues();
        });
      }
      byId("pages-insp-linekind")?.addEventListener("change", (ev) => {
        const kind = ev.target.value;
        const fallback = kind === "multiple" ? lineKinds().amountOf("multiple", deps.getDocRuns?.()?.lineSpecOf?.(null)?.value ?? 108) : LINE_KIND_START[kind];
        applyLineSpacing(kind, fallback);
      });
      byId("pages-insp-spacing")?.addEventListener("change", (ev) => applyCharSpacing(ev.target));
      byId("pages-insp-face")?.addEventListener("change", (ev) => void applyFontStyle(ev.target));
      byId("pages-insp-lineamount")?.addEventListener("change", (ev) => applyLineSpacing(byId("pages-insp-linekind").value, ev.target.value));
      for (const [inspId, srcId] of [
        ["pages-insp-style", "doc-style-select"],
        ["pages-insp-font", "doc-font-select"],
      ]) {
        byId(inspId)?.addEventListener("change", () => {
          const inspEl = byId(inspId);
          const srcEl = byId(srcId);
          if (!inspEl || !srcEl) return;
          if (inspId === "pages-insp-style" && !Array.from(srcEl.options || []).some((o) => o.value === inspEl.value)) {
            host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.applyCustomStyleFromSidebar?.(doc, inspEl.value);
            syncInspectorValues();
            return;
          }
          srcEl.value = inspEl.value;
          dispatchChange(srcEl);
          syncInspectorValues();
        });
      }
      const inspSize = byId("pages-insp-size");
      inspSize?.addEventListener("change", () => {
        const srcSize = byId("doc-font-size-input");
        if (!srcSize || !inspSize) return;
        srcSize.value = inspSize.value;
        dispatchChange(srcSize);
      });
      for (const btn of doc.querySelectorAll("[data-pages-style-btn]")) {
        btn.addEventListener("click", () => {
          byId("btn-stylebar-" + btn.dataset.pagesStyleBtn)?.click?.();
          syncInspectorValues();
        });
      }
      for (const btn of doc.querySelectorAll("[data-pages-script-btn]")) {
        btn.addEventListener("click", () => {
          byId("btn-stylebar-" + btn.dataset.pagesScriptBtn)?.click?.();
          syncInspectorValues();
        });
      }
      for (const btn of doc.querySelectorAll("[data-pages-align-btn]")) {
        btn.addEventListener("click", () => {
          byId("btn-align-" + btn.dataset.pagesAlignBtn)?.click?.();
          syncInspectorValues();
        });
      }
      extras?.bindExtras();
      objectTabs?.bindObjectTabs();
      doc.addEventListener("selectionchange", () => {
        if (isPagesActive()) scheduleInspectorSync(true);
      });
      doc.addEventListener("eo-doc-mutated", () => {
        if (isPagesActive()) scheduleInspectorSync(false);
      });
    }

    return {
      bind,
      sync,
      syncInspectorValues,
      applyTextFillMode: (mode, imageDataUrl) => extras?.applyTextFillMode(mode, imageDataUrl) ?? false,
      enhanceSlideLayoutPicker,
      setInspectorOpen: (v) => { inspectorOpen = Boolean(v); },
      openToolbarCustomizeDialog,
      applyToolbarCustomization,
      loadToolbarConfig,
      saveToolbarConfig,
    };
  }

  host.__CONSORSOFFICE_CREATE_PAGES_UI__ = createPagesUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
