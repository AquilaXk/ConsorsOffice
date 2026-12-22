// 홈 리본 SHEET 홈 그룹 빌더: ribbon-home.js의 공통 DOM·아이콘 헬퍼를 인자로 받아 같은 동작을 유지한다.
(function (host) {
  "use strict";

  host.__CONSORSOFFICE_RIBBON_HOME_SHEET__ = function (u) {
    const {
      SIZE_LIST, FONTS, document, el, byId, iconSlot, clickMenu, menuItem, enhance,
      groupEl, makeButton, makeInsetButton, addCaret, fillSelect, trackOf,
    } = u;
    const SHEET_FORMATS = Object.freeze([
      ["general", "일반"], ["number", "숫자"], ["currency", "통화"], ["accounting", "회계"],
      ["date", "간단한 날짜"], ["date-long", "자세한 날짜"], ["time", "시간"], ["percent", "백분율"],
      ["fraction", "분수"], ["scientific", "지수"], ["text", "텍스트"], ["dialog", "사용자 지정…"],
    ]);
    let sheetState = null;

    function syncSheetFormatButtons() {
      for (const kind of ["bold", "italic", "underline"]) {
        const src = byId("btn-stylebar-" + kind);
        const dst = byId("btn-sheet-home-" + kind);
        if (!src || !dst) continue;
        const pressed = src.getAttribute("aria-pressed");
        if (pressed === "true" || pressed === "false" || pressed === "mixed") {
          dst.setAttribute("aria-pressed", pressed);
          dst.classList.toggle("active", pressed === "true");
        }
      }
    }

    function sheetIconButton(label, icon, className = "") {
      const btn = el("button", "eo-home-sheet-icon-btn" + (className ? " " + className : ""));
      btn.type = "button";
      btn.setAttribute("aria-label", label);
      btn.title = label;
      btn.appendChild(iconSlot(icon));
      return btn;
    }

    function ensureSheet() {
      if (sheetState) return sheetState;
      const iconBar = byId("icon-toolbar");
      const track = trackOf(iconBar);
      if (!track) return null;
      host.__CONSORSOFFICE_RIBBON_TABS__?.ensureClipboard?.(iconBar, "SHEET");

      // The reference arrangement keeps the clipboard, then cell command tiles, font controls, alignment,
      // number formats, conditional formatting, calculation and quick edit. The older flat toolbar groups stay
      // in the DOM hidden so the existing commands keep their bound listeners.
      for (const node of track.querySelectorAll(":scope > .tb-group, :scope > .tb-sep")) {
        const clipboard = node.classList?.contains?.("eo-home-clipboard") || node.querySelector?.('[data-studio-cmd="clip-cut"]');
        const painterGroup = node.querySelector?.('[data-sheet-act="format-painter"]') && !node.classList?.contains?.("eo-home-clipboard");
        if (!clipboard && !painterGroup) node.dataset.eoHomeHide = "SHEET";
        else if (node.classList?.contains?.("tb-sep")) node.dataset.eoHomeHide = "SHEET";
      }

      const oldLook = (id) => document.querySelector(`#icon-toolbar [data-sheet-look="${id}"]`);
      const oldMenu = (act) => clickMenu(`.md-item[data-sheet-act="${act}"]`);
      const menuLook = (look) => clickMenu(`.md-item[data-sheet-look="${look}"]`);
      const menuNumfmt = (act) => {
        const selector = `.md-item[data-sheet-numfmt="${act}"]`;
        if (menuItem(selector)) return clickMenu(selector);
        return Boolean(host.__CONSORSOFFICE_SHEET_NUMFMT_DIALOG__?.run(act));
      };

      // ---- 셀: 삽입 · 삭제 · 서식 ---------------------------------------------------------------
      const cellsGroup = groupEl("eo-home-sheet-cells", "셀");
      for (const [label, icon, act] of [["삽입", "cell-insert", "cell-insert"], ["삭제", "cell-delete", "cell-delete"], ["서식", "cell-format-home", "dialog"]]) {
        const btn = makeButton("eo-home-btn", label, icon, label);
        addCaret(btn);
        btn.addEventListener("click", () => {
          if (act === "dialog") menuNumfmt("dialog");
          else oldMenu(act);
        });
        cellsGroup.appendChild(btn);
      }

      // ---- 글꼴 ---------------------------------------------------------------------------------
      const fontSize = el("select", "sb-combo eo-home-size-combo");
      fontSize.id = "sheet-font-size-input";
      fontSize.setAttribute("aria-label", "글꼴 크기");
      fillSelect(fontSize, SIZE_LIST.map((n) => [String(n), String(n)]), "11");
      fontSize.value = "11";
      const fontFace = el("select", "sb-combo sb-font-select eo-home-font-combo");
      fontFace.id = "sheet-font-select";
      fontFace.setAttribute("aria-label", "글꼴 선택");
      fillSelect(fontFace, FONTS.map((f) => [f, f]), "맑은 고딕");
      fontFace.value = "맑은 고딕";

      const fontGroup = el("div", "tb-group eo-home-group eo-home-sheet-font");
      fontGroup.setAttribute("role", "group");
      fontGroup.setAttribute("aria-label", "글꼴");
      fontGroup.title = "글꼴";
      const fontTop = el("div", "eo-home-group-row eo-home-sheet-font-top");
      fontTop.appendChild(fontFace);
      fontTop.appendChild(fontSize);
      for (const [dir, icon, id, label] of [["up", "sheet-font-grow", "font-size-up", "글꼴 크기 늘리기"], ["down", "sheet-font-shrink", "font-size-down", "글꼴 크기 줄이기"]]) {
        const btn = sheetIconButton(label, icon, "eo-home-text-btn");
        btn.id = "btn-sheet-home-size-" + dir;
        btn.addEventListener("click", () => oldLook(id)?.click());
        fontTop.appendChild(btn);
      }
      const clearFmt = sheetIconButton("서식 지우기", "sheet-clear-format", "eo-home-text-btn");
      clearFmt.id = "btn-sheet-home-clear-format";
      clearFmt.addEventListener("click", () => oldMenu("clear-formats"));
      fontTop.appendChild(clearFmt);

      const fontBottom = el("div", "eo-home-group-row eo-home-sheet-font-bottom");
      for (const [kind, label, icon] of [["bold", "굵게", "bold"], ["italic", "기울임꼴", "italic"], ["underline", "밑줄", "underline"]]) {
        const btn = makeInsetButton("eo-home-format-btn", label, icon, label);
        btn.id = "btn-sheet-home-" + kind;
        btn.setAttribute("aria-pressed", "false");
        btn.addEventListener("click", () => {
          clickMenu(`.md-item[data-studio-menu-cmd="home-${kind}"]`);
          syncSheetFormatButtons();
        });
        if (kind === "underline") {
          const caret = el("span", "eo-home-inline-caret");
          caret.setAttribute("aria-hidden", "true");
          caret.appendChild(el("span", "eo-chevron"));
          btn.appendChild(caret);
        }
        fontBottom.appendChild(btn);
      }
      const strike = makeInsetButton("eo-home-format-btn", "취소선", "sheet-strike", "취소선");
      strike.id = "btn-sheet-home-strike";
      strike.setAttribute("aria-pressed", "false");
      strike.addEventListener("click", () => void host.__CONSORSOFFICE_SHEET_FONT_API__?.formatRange?.("strike"));
      fontBottom.appendChild(strike);
      for (const [kind, label, icon] of [["sub", "아래 첨자", "sheet-sub"], ["sup", "위 첨자", "sheet-sup"]]) {
        const btn = makeInsetButton("eo-home-format-btn", label, icon, label);
        btn.id = "btn-sheet-home-" + kind;
        btn.setAttribute("aria-pressed", "false");
        btn.addEventListener("click", () => host.__CONSORSOFFICE_SHEET_IDENTICAL__?.toggleBaseline?.(kind));
        fontBottom.appendChild(btn);
      }
      for (const id of ["sheet-fill-host", "sheet-font-color-host"]) {
        const hostNode = byId(id);
        if (hostNode) fontBottom.appendChild(hostNode);
      }
      const borderBtn = sheetIconButton("테두리", "sheet-border-dotted", "eo-home-format-btn");
      borderBtn.id = "btn-sheet-home-border";
      addCaret(borderBtn);
      borderBtn.addEventListener("click", () => oldLook("dialog-border")?.click());
      fontBottom.appendChild(borderBtn);
      const hanja = sheetIconButton("한자 변환", "sheet-hanja", "eo-home-format-btn");
      hanja.id = "btn-sheet-home-hanja";
      hanja.disabled = true;
      hanja.setAttribute("aria-disabled", "true");
      fontBottom.appendChild(hanja);
      fontGroup.appendChild(fontTop);
      fontGroup.appendChild(fontBottom);

      // ---- 맞춤 ---------------------------------------------------------------------------------
      const alignGroup = el("div", "tb-group eo-home-group eo-home-sheet-align");
      alignGroup.setAttribute("role", "group");
      alignGroup.setAttribute("aria-label", "맞춤");
      alignGroup.title = "맞춤";
      const alignTop = el("div", "eo-home-group-row");
      const alignBottom = el("div", "eo-home-group-row");
      const mirrorLook = (label, icon, look, mirrorId, pressedDefault) => {
        const btn = sheetIconButton(label, icon);
        btn.dataset.eoSheetLookMirror = look;
        btn.dataset.eoSheetMirrorId = mirrorId;
        if (pressedDefault === true) btn.setAttribute("aria-pressed", "true");
        btn.addEventListener("click", () => {
          const target = oldLook(look);
          if (target) target.click();
          else menuLook(look);
          if (mirrorId === "align-center") {
            btn.setAttribute("aria-pressed", btn.getAttribute("aria-pressed") === "true" ? "false" : "true");
          }
        });
        return btn;
      };
      alignTop.appendChild(mirrorLook("텍스트 왼쪽 맞춤", "align-left", "align-left", "align-left"));
      alignTop.appendChild(mirrorLook("가운데 맞춤", "align-center", "align-center", "align-center", true));
      alignTop.appendChild(mirrorLook("텍스트 오른쪽 맞춤", "align-right", "align-right", "align-right"));
      alignTop.appendChild(mirrorLook("양쪽 맞춤", "align-justify", "align-justify", "align-justify"));
      const orientBtn = sheetIconButton("세로 쓰기", "sheet-orientation");
      orientBtn.addEventListener("click", () => menuLook("rot-vertical"));
      alignTop.appendChild(orientBtn);
      const rowFitBtn = sheetIconButton("행 높이 자동 맞춤", "sheet-row-fit");
      rowFitBtn.addEventListener("click", () => oldMenu("row-autofit"));
      alignTop.appendChild(rowFitBtn);
      const colFitBtn = sheetIconButton("열 너비 자동 맞춤", "sheet-col-fit");
      colFitBtn.addEventListener("click", () => oldMenu("col-autofit"));
      alignTop.appendChild(colFitBtn);

      alignBottom.appendChild(mirrorLook("위쪽 맞춤", "valign-top", "valign-top", "valign-top"));
      alignBottom.appendChild(mirrorLook("가운데 맞춤(세로)", "valign-middle", "valign-middle", "valign-middle"));
      alignBottom.appendChild(mirrorLook("아래쪽 맞춤", "valign-bottom", "valign-bottom", "valign-bottom"));
      const fitCellBtn = sheetIconButton("셀에 맞춤(축소)", "sheet-shrink-fit");
      fitCellBtn.addEventListener("click", () => menuLook("dialog-align"));
      alignBottom.appendChild(fitCellBtn);
      const mergeBtn = sheetIconButton("셀 병합", "merge-cells");
      mergeBtn.id = "btn-sheet-home-merge";
      mergeBtn.addEventListener("click", () => oldMenu("merge"));
      alignBottom.appendChild(mergeBtn);
      const outdentBtn = sheetIconButton("내어쓰기", "sheet-indent-dec");
      outdentBtn.addEventListener("click", () => oldLook("indent-dec")?.click());
      alignBottom.appendChild(outdentBtn);
      const indentBtn = sheetIconButton("들여쓰기", "sheet-indent-inc");
      indentBtn.addEventListener("click", () => oldLook("indent-inc")?.click());
      alignBottom.appendChild(indentBtn);
      addCaret(indentBtn);
      alignGroup.appendChild(alignTop);
      alignGroup.appendChild(alignBottom);

      // ---- 표시 형식 ----------------------------------------------------------------------------
      const formatSelect = el("select", "sb-combo eo-home-combo");
      formatSelect.id = "sheet-numfmt-combo";
      formatSelect.setAttribute("aria-label", "표시 형식");
      fillSelect(formatSelect, SHEET_FORMATS, "general");
      const formatWrap = el("div", "eo-home-format-combo");
      formatWrap.appendChild(formatSelect);
      formatSelect.addEventListener("change", () => {
        const action = formatSelect.value || "general";
        if (action === "dialog") menuNumfmt("dialog");
        else menuNumfmt(action);
      });
      const formatGroup = el("div", "tb-group eo-home-group eo-home-sheet-numfmt");
      formatGroup.setAttribute("role", "group");
      formatGroup.setAttribute("aria-label", "표시 형식");
      formatGroup.title = "표시 형식";
      const numTop = el("div", "eo-home-group-row");
      numTop.appendChild(formatWrap);
      const numBottom = el("div", "eo-home-group-row");
      for (const [label, icon, act] of [["통화 스타일", "currency", "currency"], ["백분율 스타일", "percent", "percent"], ["쉼표 스타일", "decimal-comma", "comma"], ["자릿수 줄임", "decimal-down", "decimal-down"], ["자릿수 늘림", "decimal-up", "decimal-up"]]) {
        const btn = sheetIconButton(label, icon);
        btn.dataset.sheetNumfmtAction = act;
        if (act === "currency") addCaret(btn);
        btn.addEventListener("click", () => menuNumfmt(act));
        numBottom.appendChild(btn);
      }
      formatGroup.appendChild(numTop);
      formatGroup.appendChild(numBottom);

      // ---- 조건부 서식 --------------------------------------------------------------------------
      const cfGroup = el("div", "tb-group eo-home-group eo-home-sheet-cfgroup");
      cfGroup.setAttribute("role", "group");
      cfGroup.setAttribute("aria-label", "조건부 서식");
      cfGroup.title = "조건부 서식";
      const cf = makeButton("eo-home-btn", "조건부 서식", "conditional-format", "조건부 서식");
      cf.id = "btn-sheet-home-cf";
      cf.classList.add("eo-home-btn-multiline");
      const cfLabel = cf.querySelector(".eo-home-btn-label");
      if (cfLabel) cfLabel.textContent = "조건부\n서식";
      addCaret(cf);
      cf.addEventListener("click", () => clickMenu('.md-item[data-sheet-cf="new"]'));
      cfGroup.appendChild(cf);

      // ---- 계산 · 정렬 --------------------------------------------------------------------------
      const calcGroup = el("div", "tb-group eo-home-group eo-home-sheet-calc");
      calcGroup.setAttribute("role", "group");
      calcGroup.setAttribute("aria-label", "계산");
      calcGroup.title = "계산";
      const calcTop = el("div", "eo-home-group-row");
      const calcBottom = el("div", "eo-home-group-row");
      const autoSum = sheetIconButton("자동 합계", "sheet-autosum", "eo-home-sheet-text-btn");
      autoSum.id = "btn-sheet-home-autosum";
      autoSum.appendChild(el("span", "eo-home-sheet-inline-label", "자동 합계"));
      addCaret(autoSum);
      autoSum.addEventListener("click", () => byId("btn-sheet-autosum")?.click());
      calcTop.appendChild(autoSum);
      const sort = sheetIconButton("정렬", "sort-az", "eo-home-sheet-text-btn");
      sort.id = "btn-sheet-home-sort";
      sort.appendChild(el("span", "eo-home-sheet-inline-label", "정렬"));
      addCaret(sort);
      sort.addEventListener("click", () => clickMenu('.md-item[data-sheet-act="sort-dialog"]'));
      calcBottom.appendChild(sort);
      calcGroup.appendChild(calcTop);
      calcGroup.appendChild(calcBottom);

      // ---- 빠른 채우기 · 필터 -------------------------------------------------------------------
      const quickGroup = el("div", "tb-group eo-home-group eo-home-sheet-quick");
      quickGroup.setAttribute("role", "group");
      quickGroup.setAttribute("aria-label", "편집");
      quickGroup.title = "편집";
      const quickTop = el("div", "eo-home-group-row");
      const quickBottom = el("div", "eo-home-group-row");
      const quickFill = sheetIconButton("빠른 채우기", "sheet-quick-fill");
      quickFill.id = "btn-sheet-home-flash-fill";
      quickFill.addEventListener("click", () => oldMenu("flash-fill"));
      quickTop.appendChild(quickFill);
      const filterBtn = sheetIconButton("필터", "filter");
      filterBtn.id = "btn-sheet-home-filter";
      filterBtn.addEventListener("click", () => oldMenu("filter-toggle"));
      const filterArrow = el("span", "eo-home-inline-caret eo-home-inline-caret-right");
      filterArrow.setAttribute("aria-hidden", "true");
      filterArrow.appendChild(el("span", "eo-chevron"));
      filterBtn.appendChild(filterArrow);
      quickBottom.appendChild(filterBtn);
      quickGroup.appendChild(quickTop);
      quickGroup.appendChild(quickBottom);

      const clipboardGroup = track.querySelector(".eo-home-clipboard");
      const anchor = clipboardGroup ? clipboardGroup.nextSibling : track.firstChild;
      for (const group of [cellsGroup, fontGroup, alignGroup, formatGroup, cfGroup, calcGroup, quickGroup]) {
        track.insertBefore(group, anchor);
      }
      // Move the old painter group out of the way so only the clipboard copy stays.
      for (const sep of track.querySelectorAll(":scope > .tb-sep")) sep.dataset.eoHomeHide = "SHEET";
      for (const group of track.querySelectorAll(":scope > .tb-group")) {
        if (group === clipboardGroup || group === cellsGroup || group === fontGroup || group === alignGroup || group === formatGroup || group === cfGroup || group === calcGroup || group === quickGroup) continue;
        group.dataset.eoHomeHide = "SHEET";
      }

      const fontApi = () => host.__CONSORSOFFICE_SHEET_FONT_API__;
      fontFace.addEventListener("change", () => void fontApi()?.setFontFamily?.(fontFace.value));
      fontSize.addEventListener("change", () => {
        const pt = Number.parseFloat(fontSize.value);
        if (!Number.isFinite(pt)) return;
        const px = Math.round((pt / 0.75) * 100) / 100 + "px";
        void fontApi()?.formatRange?.("fontSize", px);
      });
      document.addEventListener("click", (ev) => {
        const item = ev.target?.closest?.("[data-sheet-numfmt]");
        if (!item) return;
        const value = item.dataset.sheetNumfmt;
        if (SHEET_FORMATS.some(([id]) => id === value) && formatSelect.value !== value) {
          formatSelect.value = value;
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(formatSelect);
        }
      });
      document.addEventListener("mouseup", syncSheetFormatButtons);
      document.addEventListener("keyup", syncSheetFormatButtons);

      enhance(track);
      sheetState = { fontGroup, cellsGroup, formatWrap, formatSelect, fontSize, fontFace, alignGroup, formatGroup, cfGroup, calcGroup, quickGroup };
      return sheetState;
    }

    return { ensureSheet, syncSheetFormatButtons };
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
