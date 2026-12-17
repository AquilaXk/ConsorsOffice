// 홈 탭 서식 리본(2단계 C05·C07): DOC/SHEET/SLIDE 홈 탭의 서식 컨트롤을 80pt 리본 안에서
// 참조 보고서 실측 배치로 묶는다. 기존 도구줄 버튼·콤보를 그대로 옮기거나(글꼴·크기 그룹),
// 기존 명령 항목을 호출하는 새 컨트롤을 덧붙여 서식 적용·실행 취소·저장 경로를 바꾸지 않는다.
// 새 컨트롤 클래스는 홈 리본 전용이며 대화상자 키트와 무관하다. 색은 tokens.css 토큰만 CSS에서 쓴다.
(function (host) {
  "use strict";

  const document = host.document;
  if (!document) return;

  const SIZE_LIST = Object.freeze([8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]);
  const FONTS = Object.freeze(["맑은 고딕", "함초롬바탕", "함초롬돋움", "Pretendard", "나눔고딕", "바탕", "돋움", "궁서"]);
  const DOC_STYLES = Object.freeze([
    { name: "표준", label: "표준" },
    { name: "간격 없음", label: "간격 없음" },
    { name: "제목 1", label: "제목 1" },
    { name: "제목 2", label: "제목 2" },
    { name: "제목 3", label: "제목 3" },
    { name: "제목 4", label: "제목 4" },
  ]);
  const SHEET_FORMATS = Object.freeze([
    ["general", "일반"], ["number", "숫자"], ["currency", "통화"], ["accounting", "회계"],
    ["date", "간단한 날짜"], ["date-long", "자세한 날짜"], ["time", "시간"], ["percent", "백분율"],
    ["fraction", "분수"], ["scientific", "지수"], ["text", "텍스트"], ["dialog", "사용자 지정…"],
  ]);
  const SLIDE_SHAPES = Object.freeze([
    ["ellipse", "원", "shape-circle"], ["triangle", "삼각형", "shape-triangle"],
    ["line", "선", "shape-line"], ["rightArrow", "화살표", "shape-arrow"],
    ["star5", "별", "shape-star"], ["callout", "설명 상자", "shape"],
    ["rect", "직사각형", "shape-rect"], ["roundRect", "둥근 사각형", "shape-round"],
    ["diamond", "마름모", "shape-diamond"], ["textbox", "텍스트 상자", "text-box"],
    ["image", "그림", "image"], ["table", "표", "table"],
  ]);
  const LINE_SPACINGS = Object.freeze([["100", "1.0"], ["115", "1.15"], ["150", "1.5"], ["200", "2.0"]]);

  let docState = null;
  let sheetState = null;
  let slideState = null;
  let currentModule = null;
  let currentTab = "home";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function trackOf(bar) {
    return bar?.querySelector(".tb-scroll-track") || bar || null;
  }

  function fire(node, type) {
    const EventCtor = host.Event;
    if (typeof EventCtor === "function") node.dispatchEvent(new EventCtor(type, { bubbles: true }));
    else node.dispatchEvent({ type, target: node, bubbles: true });
  }

  function iconSlot(name) {
    const span = el("span", "eo-ribbon-btn-icon eo-home-btn-icon");
    span.dataset.icon = name;
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  function menuItem(selector) {
    const nodes = [...document.querySelectorAll(selector)];
    return nodes.find((node) => !node.hidden && !node.closest("[hidden]")) || nodes[0] || null;
  }

  function clickMenu(selector) {
    const item = menuItem(selector);
    if (!item || item.getAttribute("aria-disabled") === "true") return false;
    item.click();
    return true;
  }

  function addCaret(btn) {
    if (!btn || btn.querySelector(".eo-ribbon-caret")) return;
    const caret = el("span", "eo-ribbon-caret");
    caret.setAttribute("aria-hidden", "true");
    caret.appendChild(el("span", "eo-chevron"));
    btn.appendChild(caret);
  }

  function makeButton(className, label, icon, title) {
    const btn = el("button", className);
    btn.type = "button";
    btn.setAttribute("aria-label", label);
    btn.title = title || label;
    if (icon) btn.appendChild(iconSlot(icon));
    btn.appendChild(el("span", "eo-home-btn-label", label));
    return btn;
  }

  function makeInsetButton(className, label, icon, title) {
    const btn = el("button", className);
    btn.type = "button";
    btn.setAttribute("aria-label", label);
    btn.title = title || label;
    if (icon) btn.appendChild(iconSlot(icon));
    return btn;
  }

  function groupEl(className, label) {
    const g = el("div", "tb-group eo-home-group " + className);
    g.setAttribute("role", "group");
    g.setAttribute("aria-label", label);
    g.title = label;
    return g;
  }

  function fillSelect(select, pairs, selected) {
    for (const [value, label] of pairs) {
      const opt = el("option", "", label);
      opt.value = value;
      if (value === selected) opt.selected = true;
      select.appendChild(opt);
    }
    return select;
  }

  function enhance(root) {
    host.__EASYOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, root);
    host.__EASYOFFICE_ICONS__?.applyIcons?.(document, root);
  }

  // ---- 크기 콤보: 값 상자 전체가 콤보(클릭·Alt+↓로 8~72 목록) --------------------------------
  function attachSizeMenu(input) {
    if (!input || input.dataset.eoSizeMenu === "true") return;
    const box = input.closest(".sb-size-group") || input.parentElement;
    if (!box) return;
    input.dataset.eoSizeMenu = "true";
    const menu = el("div", "eo-size-menu");
    menu.id = input.id + "-size-menu";
    menu.hidden = true;
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", "글꼴 크기 목록");
    for (const size of SIZE_LIST) {
      const opt = el("button", "eo-size-option", String(size));
      opt.type = "button";
      opt.setAttribute("role", "option");
      opt.setAttribute("aria-selected", "false");
      opt.dataset.size = String(size);
      opt.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      opt.addEventListener("click", () => {
        input.value = String(size);
        fire(input, "change");
        close();
        input.focus?.();
      });
      menu.appendChild(opt);
    }
    box.appendChild(menu);
    input.setAttribute("aria-haspopup", "listbox");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", menu.id);
    function mark() {
      const current = String(Math.round(Number.parseFloat(input.value) || 0));
      for (const opt of menu.querySelectorAll(".eo-size-option")) {
        const on = opt.dataset.size === current;
        opt.setAttribute("aria-selected", String(on));
        opt.classList.toggle("selected", on);
      }
    }
    function outside(ev) {
      if (!box.contains(ev.target)) close();
    }
    function resetLayer() {
      try { menu.hidePopover?.(); } catch { /* hidden already */ }
      if (menu.hasAttribute("popover")) menu.removeAttribute("popover");
    }
    function close() {
      if (menu.hidden) return;
      resetLayer();
      menu.hidden = true;
      input.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", outside, true);
    }
    function open() {
      if (!menu.hidden) return;
      mark();
      menu.hidden = false;
      input.setAttribute("aria-expanded", "true");
      const screenRect = (node) => host.__EASYOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
      const rect = screenRect(input);
      if (rect && rect.width > 0) {
        menu.style.position = "fixed";
        menu.style.inset = "auto";
        menu.style.margin = "0";
        menu.style.left = Math.round(rect.left) + "px";
        menu.style.top = Math.round(rect.bottom + 2) + "px";
        menu.style.minWidth = Math.round(rect.width) + "px";
        menu.style.zIndex = "12000";
      }
      if (typeof menu.showPopover === "function") {
        menu.setAttribute("popover", "manual");
        try { menu.showPopover(); } catch { /* older engines use the fixed box */ }
      }
      document.addEventListener("mousedown", outside, true);
    }
    function toggle() {
      if (menu.hidden) open();
      else close();
    }
    input.addEventListener("click", (ev) => {
      if (ev.target === input) toggle();
    });
    input.addEventListener("keydown", (ev) => {
      if ((ev.key === "ArrowDown" && ev.altKey) || ev.key === "F4") {
        ev.preventDefault?.();
        open();
      } else if (ev.key === "Escape" && !menu.hidden) {
        ev.preventDefault?.();
        close();
      }
    });
    menu.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        close();
        input.focus?.();
      }
    });
  }

  // ---- DOC 홈 ------------------------------------------------------------------------------------
  function ensureDoc() {
    if (docState) {
      if (docState.fieldGrid.parentNode !== docState.fontGroup) docState.fontGroup.appendChild(docState.fieldGrid);
      return docState;
    }
    const styleBar = byId("doc-style-bar");
    const iconBar = byId("icon-toolbar");
    const track = trackOf(iconBar);
    const fieldGrid = styleBar?.querySelector(".sb-field-grid");
    if (!track || !fieldGrid) return null;
    host.__EASYOFFICE_RIBBON_TABS__?.ensureClipboard?.(iconBar, "DOC");

    const fontGroup = groupEl("eo-home-doc-font", "글꼴");
    const orig = { parent: fieldGrid.parentNode, next: fieldGrid.nextSibling };
    const firstGroup = track.querySelector(".tb-group");
    fontGroup.appendChild(fieldGrid);
    if (firstGroup && firstGroup.parentNode) firstGroup.parentNode.insertBefore(fontGroup, firstGroup.nextSibling);
    else track.appendChild(fontGroup);
    fieldGrid.classList.add("eo-home-doc-fields");

    attachSizeMenu(byId("doc-font-size-input"));

    const up = makeInsetButton("eo-home-text-btn", "글자 크기 크게", null, "글자 크기 크게");
    up.textContent = "A+";
    up.id = "btn-doc-home-size-up";
    up.addEventListener("click", () => byId("btn-size-up")?.click());
    const down = makeInsetButton("eo-home-text-btn", "글자 크기 작게", null, "글자 크기 작게");
    down.textContent = "A-";
    down.id = "btn-doc-home-size-down";
    down.addEventListener("click", () => byId("btn-size-down")?.click());
    const fontDialog = makeInsetButton("eo-home-icon-btn", "글꼴", "text-cursor", "글꼴…");
    fontDialog.addEventListener("click", () => clickMenu('.md-item[data-kinds="DOC"][data-studio-menu-cmd="font-dialog"]'));
    fieldGrid.appendChild(up);
    fieldGrid.appendChild(down);
    fieldGrid.appendChild(fontDialog);

    const galleryGroup = groupEl("eo-home-doc-styles", "스타일");
    const gallery = el("div", "eo-style-gallery");
    gallery.setAttribute("role", "group");
    gallery.setAttribute("aria-label", "스타일 갤러리");
    const tiles = [];
    function syncTiles() {
      const value = byId("doc-style-select")?.value || "표준";
      for (const tile of tiles) {
        const on = tile.dataset.style === value;
        tile.setAttribute("aria-pressed", String(on));
        tile.classList.toggle("selected", on);
      }
    }
    function applyStyle(name) {
      const select = byId("doc-style-select");
      if (!select) return;
      if (name === "간격 없음") {
        select.value = "표준";
        fire(select, "change");
        for (const id of ["doc-space-before-input", "doc-space-after-input"]) {
          const input = byId(id);
          if (input) {
            input.value = "0";
            fire(input, "change");
          }
        }
        const ls = byId("doc-linespacing-select");
        if (ls) {
          ls.value = "100";
          fire(ls, "change");
        }
      } else {
        select.value = name;
        fire(select, "change");
      }
      syncTiles();
    }
    for (const style of DOC_STYLES) {
      const tile = el("button", "eo-style-tile");
      tile.type = "button";
      tile.dataset.style = style.name;
      tile.setAttribute("aria-pressed", "false");
      tile.setAttribute("aria-label", style.label);
      tile.title = style.label;
      tile.appendChild(el("span", "eo-style-tile-preview", "가나다AaBb"));
      tile.appendChild(el("span", "eo-style-tile-label", style.label));
      tile.addEventListener("click", () => applyStyle(style.name));
      tiles.push(tile);
      gallery.appendChild(tile);
    }
    galleryGroup.appendChild(gallery);
    track.appendChild(galleryGroup);
    byId("doc-style-select")?.addEventListener("change", syncTiles);
    document.addEventListener("selectionchange", syncTiles);
    enhance(galleryGroup);

    const hidePatterns = [
      '[data-studio-cmd="home-style"]', '[data-studio-cmd="para-shape"]',
      '[data-studio-cmd="insert-table"]', '[data-studio-cmd="insert-shape"]',
      '[data-studio-cmd="mod-symbol"]', '[data-studio-cmd="insert-equation"]',
      '[data-studio-cmd="mod-header"]', '[data-studio-cmd="palette"]',
      "#btn-toggle-ctrl-marks", "#btn-toggle-para-marks", "#btn-toggle-doc-grid",
    ];
    for (const g of track.querySelectorAll(":scope > .tb-group")) {
      if (g === fontGroup || g === galleryGroup) continue;
      if (hidePatterns.some((sel) => g.querySelector(sel))) g.dataset.eoHomeHide = "DOC";
    }
    docState = { fieldGrid, orig, fontGroup, galleryGroup, syncTiles };
    enhance(track);
    syncTiles();
    return docState;
  }

  function parkDoc() {
    if (!docState) return;
    const { fieldGrid, orig, fontGroup } = docState;
    if (fieldGrid.parentNode === fontGroup && orig.parent) {
      if (orig.next && orig.next.parentNode === orig.parent) orig.parent.insertBefore(fieldGrid, orig.next);
      else orig.parent.appendChild(fieldGrid);
    }
  }

  // ---- SHEET 홈 ----------------------------------------------------------------------------------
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

  function ensureSheet() {
    if (sheetState) return sheetState;
    const iconBar = byId("icon-toolbar");
    const track = trackOf(iconBar);
    if (!track) return null;
    host.__EASYOFFICE_RIBBON_TABS__?.ensureClipboard?.(iconBar, "SHEET");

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

    const fontGroup = groupEl("eo-home-sheet-font", "글꼴");
    const fontTop = el("div", "eo-home-group-row");
    fontTop.appendChild(fontFace);
    fontTop.appendChild(fontSize);
    for (const [dir, text, id] of [["up", "A+", "font-size-up"], ["down", "A-", "font-size-down"]]) {
      const btn = makeInsetButton("eo-home-text-btn", dir === "up" ? "글꼴 크기 늘리기" : "글꼴 크기 줄이기", null, dir === "up" ? "글꼴 크기 늘리기" : "글꼴 크기 줄이기");
      btn.id = "btn-sheet-home-size-" + dir;
      btn.textContent = text;
      btn.addEventListener("click", () => document.querySelector(`#icon-toolbar [data-sheet-look="${id}"]`)?.click());
      fontTop.appendChild(btn);
    }
    const fontBottom = el("div", "eo-home-group-row");
    for (const [kind, label, icon] of [["bold", "굵게", "bold"], ["italic", "기울임꼴", "italic"], ["underline", "밑줄", "underline"]]) {
      const btn = makeInsetButton("eo-home-format-btn", label, icon, label);
      btn.id = "btn-sheet-home-" + kind;
      btn.setAttribute("aria-pressed", "false");
      btn.addEventListener("click", () => {
        clickMenu(`.md-item[data-studio-menu-cmd="home-${kind}"]`);
        syncSheetFormatButtons();
      });
      fontBottom.appendChild(btn);
    }
    for (const id of ["sheet-fill-host", "sheet-font-color-host"]) {
      const hostNode = byId(id);
      if (hostNode) fontBottom.appendChild(hostNode);
    }
    fontGroup.appendChild(fontTop);
    fontGroup.appendChild(fontBottom);

    const cellsGroup = groupEl("eo-home-sheet-cells", "셀");
    for (const [label, icon, act] of [["삽입", "file-plus", "cell-insert"], ["삭제", "trash", "cell-delete"], ["서식", "settings", "dialog"]]) {
      const btn = makeButton("eo-home-btn", label, icon, label);
      btn.addEventListener("click", () => {
        if (act === "dialog") clickMenu('.md-item[data-sheet-numfmt="dialog"]');
        else clickMenu(`.md-item[data-sheet-act="${act}"]`);
      });
      cellsGroup.appendChild(btn);
    }

    const formatWrap = el("div", "eo-home-format-combo");
    const formatSelect = el("select", "sb-combo eo-home-combo");
    formatSelect.id = "sheet-numfmt-combo";
    formatSelect.setAttribute("aria-label", "표시 형식");
    fillSelect(formatSelect, SHEET_FORMATS, "general");
    formatWrap.appendChild(formatSelect);
    formatSelect.addEventListener("change", () => {
      const action = formatSelect.value || "general";
      if (action === "dialog") clickMenu('.md-item[data-sheet-numfmt="dialog"]');
      else clickMenu(`.md-item[data-sheet-numfmt="${action}"]`);
    });

    const firstGroup = track.querySelector(".tb-group");
    const anchor = firstGroup && firstGroup.parentNode ? firstGroup.nextSibling : null;
    track.insertBefore(cellsGroup, anchor);
    track.insertBefore(fontGroup, anchor);

    const numfmtGroup = [...track.querySelectorAll(":scope > .tb-group")].find((g) => g.querySelector("[data-sheet-numfmt]"));
    if (numfmtGroup) numfmtGroup.insertBefore(formatWrap, numfmtGroup.firstChild);

    const alignGroup = [...track.querySelectorAll(":scope > .tb-group")].find((g) => g.querySelector('[data-sheet-look="align-left"]'));
    if (alignGroup) {
      const merge = makeButton("eo-home-btn eo-home-btn-compact", "셀 병합", "table", "셀 병합");
      merge.id = "btn-sheet-home-merge";
      merge.addEventListener("click", () => clickMenu('.md-item[data-kinds="SHEET"][data-sheet-act="merge"]'));
      alignGroup.insertBefore(merge, alignGroup.querySelector('[data-sheet-look="wrap"]') || null);
    }

    const autosumGroup = [...track.querySelectorAll(":scope > .tb-group")].find((g) => g.querySelector("#btn-sheet-autosum"));
    if (autosumGroup) {
      const cf = makeButton("eo-home-btn eo-home-btn-compact", "조건부 서식", "styles", "조건부 서식");
      cf.id = "btn-sheet-home-cf";
      addCaret(cf);
      cf.addEventListener("click", () => clickMenu('.md-item[data-sheet-cf="new"]'));
      const sort = makeButton("eo-home-btn eo-home-btn-compact", "정렬", "arrow-down", "정렬");
      sort.id = "btn-sheet-home-sort";
      addCaret(sort);
      sort.addEventListener("click", () => clickMenu('.md-item[data-studio-menu-cmd="data-sort"]'));
      autosumGroup.appendChild(cf);
      autosumGroup.appendChild(sort);
    }

    const keep = (g) => g === cellsGroup || g === fontGroup || g === numfmtGroup || g === alignGroup || g === autosumGroup
      || g.querySelector('[data-studio-cmd="clip-cut"]')
      || g.querySelector('[data-sheet-act="format-painter"]');
    for (const g of track.querySelectorAll(":scope > .tb-group")) {
      if (!keep(g)) g.dataset.eoHomeHide = "SHEET";
    }

    const fontApi = () => host.__EASYOFFICE_SHEET_FONT_API__;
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
        host.__EASYOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(formatSelect);
      }
    });
    document.addEventListener("mouseup", syncSheetFormatButtons);
    document.addEventListener("keyup", syncSheetFormatButtons);

    enhance(track);
    sheetState = { fontGroup, cellsGroup, formatWrap, formatSelect, fontSize, fontFace };
    return sheetState;
  }

  // ---- SLIDE 홈 ----------------------------------------------------------------------------------
  function selectedTextElements() {
    const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
    if (!canvas) return { canvas, els: [] };
    const ids = canvas.getSelectedIds?.() || [];
    const els = (canvas.getElements?.() || []).filter((e) => ids.includes(e.id) && (e.kind === "textbox" || e.kind === "shape"));
    return { canvas, els };
  }

  function applySlideBaseline(kind) {
    const { canvas, els } = selectedTextElements();
    if (!canvas || els.length === 0) return;
    canvas.mutateWithUndo(() => {
      for (const el of els) {
        const next = el.baseline === kind ? "" : kind;
        canvas.updateElement(el.id, { baseline: next }, { recordUndo: false });
      }
      return true;
    });
  }

  function ensureSlide() {
    if (slideState) return slideState;
    const toolbar = byId("slide-toolbar");
    const toolbarTrack = trackOf(toolbar);
    const styleBar = byId("slide-style-bar");
    const styleTrack = trackOf(styleBar);
    if (!toolbarTrack || !styleTrack) return null;
    host.__EASYOFFICE_RIBBON_TABS__?.ensureClipboard?.(toolbar, "SLIDE");

    const styleGroup = groupEl("eo-home-slide-type", "글꼴");
    const strike = makeInsetButton("eo-home-format-btn", "취소선", "strikethrough", "취소선");
    strike.id = "btn-slide-home-strike";
    strike.addEventListener("click", () => host.__EASYOFFICE_SLIDE_RUN_ACT__?.("font-strike"));
    const sup = makeInsetButton("eo-home-format-btn", "위 첨자", "superscript", "위 첨자");
    sup.id = "btn-slide-home-sup";
    sup.addEventListener("click", () => applySlideBaseline("super"));
    const sub = makeInsetButton("eo-home-format-btn", "아래 첨자", "subscript", "아래 첨자");
    sub.id = "btn-slide-home-sub";
    sub.addEventListener("click", () => applySlideBaseline("sub"));
    styleGroup.appendChild(strike);
    styleGroup.appendChild(sup);
    styleGroup.appendChild(sub);
    const colorHost = byId("slide-textcolor-host");
    const charGroup = colorHost?.closest(".sb-group") || colorHost?.parentElement;
    if (charGroup) charGroup.insertBefore(styleGroup, colorHost || null);
    else styleTrack.appendChild(styleGroup);

    const paraGroup = groupEl("eo-home-slide-para", "단락");
    const spacing = el("select", "sb-combo eo-home-spacing-combo");
    spacing.id = "slide-linespacing-select";
    spacing.setAttribute("aria-label", "줄 간격");
    fillSelect(spacing, LINE_SPACINGS, "100");
    spacing.addEventListener("change", () => {
      const { canvas, els } = selectedTextElements();
      if (!canvas || els.length === 0) return;
      const pct = Number.parseInt(spacing.value, 10) || 100;
      canvas.mutateWithUndo(() => {
        for (const el of els) {
          const para = { ...(el.para || {}), lineSpacingPct: pct };
          if (pct === 100) delete para.lineSpacingPct;
          canvas.updateElement(el.id, { para: Object.keys(para).length ? para : undefined }, { recordUndo: false });
        }
        return true;
      });
    });
    paraGroup.appendChild(spacing);
    const anchorBtn = makeInsetButton("eo-home-icon-btn", "텍스트 맞춤", "valign-middle", "텍스트 맞춤");
    addCaret(anchorBtn);
    anchorBtn.addEventListener("click", () => {
      const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
      const current = canvas?.getSelectedElement?.()?.textAnchor || "middle";
      const next = current === "top" ? "middle" : current === "middle" ? "bottom" : "top";
      host.__EASYOFFICE_SLIDE_RUN_ACT__?.("text-anchor:" + next);
    });
    paraGroup.appendChild(anchorBtn);
    const dirBtn = makeInsetButton("eo-home-icon-btn", "텍스트 방향", "text-direction", "텍스트 방향");
    addCaret(dirBtn);
    dirBtn.addEventListener("click", () => {
      const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
      const current = canvas?.getSelectedElement?.()?.textDir || "horz";
      const next = current === "horz" ? "rotate90" : current === "rotate90" ? "rotate270" : current === "rotate270" ? "stacked" : "horz";
      host.__EASYOFFICE_SLIDE_RUN_ACT__?.("text-dir:" + next);
    });
    paraGroup.appendChild(dirBtn);
    const orderBack = makeInsetButton("eo-home-icon-btn", "뒤로 보내기", "layers-back", "뒤로 보내기");
    orderBack.addEventListener("click", () => host.__EASYOFFICE_SLIDE_CONTEXT_MENU__?.runCanvasAction?.("send-backward"));
    const orderFront = makeInsetButton("eo-home-icon-btn", "앞으로 가져오기", "layers-front", "앞으로 가져오기");
    orderFront.addEventListener("click", () => host.__EASYOFFICE_SLIDE_CONTEXT_MENU__?.runCanvasAction?.("bring-forward"));
    paraGroup.appendChild(orderBack);
    paraGroup.appendChild(orderFront);
    styleTrack.appendChild(paraGroup);

    const shapeGroup = groupEl("eo-home-slide-shapes", "도형");
    const grid = el("div", "eo-shape-gallery");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", "도형 갤러리");
    for (const [shape, label, icon] of SLIDE_SHAPES) {
      const btn = makeInsetButton("eo-shape-tile", label, icon, label);
      btn.dataset.shape = shape;
      btn.addEventListener("click", () => {
        if (shape === "image") {
          clickMenu('.md-item[data-kinds="SLIDE"][data-slide-act="insert-picture"]');
          return;
        }
        if (shape === "textbox") {
          clickMenu('.md-item[data-kinds="SLIDE"][data-slide-act="insert-textbox"]');
          return;
        }
        if (shape === "table") {
          clickMenu('.md-item[data-studio-menu-cmd="insert-table"]');
          return;
        }
        const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
        if (!canvas) return;
        const stage = canvas.stageSize?.() || { w: 960, h: 540 };
        const n = canvas.getElements?.().length || 0;
        const offset = (n % 6) * 16;
        const thin = shape === "line";
        const w = thin ? 150 : 140;
        const h = thin ? 20 : 90;
        canvas.addElement({
          kind: "shape", shapeType: shape, x: Math.round(stage.w * 0.25) + offset, y: Math.round(stage.h * 0.25) + offset,
          w, h, text: shape === "callout" ? "설명" : "", fill: thin ? "" : "4472C4", stroke: "1D4ED8", strokeWidthPt: 1.5,
        });
      });
      grid.appendChild(btn);
    }
    shapeGroup.appendChild(grid);
    const showGroup = [...toolbarTrack.querySelectorAll(":scope > .tb-group")].find((g) => g.querySelector("#btn-slide-show"));
    if (showGroup && showGroup.parentNode) showGroup.parentNode.insertBefore(shapeGroup, showGroup);
    else toolbarTrack.appendChild(shapeGroup);

    enhance(styleGroup);
    enhance(paraGroup);
    enhance(shapeGroup);
    slideState = { styleGroup, paraGroup, shapeGroup };
    return slideState;
  }

  // ---- C06·C28 탭 껍데기: 테마·화면 전환·애니메이션 리본 갤러리 --------------------------------
  function galleryGroup(className, label) {
    const g = groupEl(className, label);
    g.classList.add("eo-ribbon-gallery-group");
    return g;
  }

  function buildThemeGallery() {
    const themes = host.__EASYOFFICE_SLIDE_THEMES__?.THEMES || [];
    const g = galleryGroup("eo-ribbon-theme-gallery", "테마");
    const strip = el("div", "eo-ribbon-gallery");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "테마 갤러리");
    const current = () => host.__EASYOFFICE_SLIDE_CANVAS__?.currentSlide?.()?.colorScheme?.name || "";
    const tiles = [];
    function mark() {
      const name = current();
      for (const tile of tiles) {
        const on = tile.dataset.themeName === name;
        tile.classList.toggle("selected", on);
        tile.setAttribute("aria-pressed", String(on));
      }
    }
    for (const theme of themes) {
      const tile = el("button", "eo-ribbon-gallery-tile eo-ribbon-theme-tile");
      tile.type = "button";
      tile.dataset.themeId = theme.id;
      tile.dataset.themeName = theme.name;
      tile.title = theme.name;
      tile.setAttribute("aria-label", theme.name);
      tile.setAttribute("aria-pressed", "false");
      const swatches = el("span", "eo-theme-swatches");
      for (const hex of (theme.colors || []).slice(4, 8)) {
        const chip = el("span", "eo-theme-swatch");
        chip.style.setProperty("--theme-chip", "#" + hex);
        swatches.appendChild(chip);
      }
      tile.appendChild(swatches);
      tile.appendChild(el("span", "eo-ribbon-gallery-caption", theme.name));
      tile.addEventListener("click", () => {
        void Promise.resolve(host.__EASYOFFICE_SLIDE_THEMES_UI__?.applyThemeWithUndo?.(theme, { applyBackground: true })).then(mark);
      });
      tiles.push(tile);
      strip.appendChild(tile);
    }
    const detail = makeInsetButton("eo-home-icon-btn", "테마", "styles", "테마…");
    detail.textContent = "테마…";
    detail.addEventListener("click", () => clickMenu('.md-item[data-kinds="SLIDE"][data-slide-act="theme-gallery"]'));
    g.appendChild(strip);
    g.appendChild(detail);
    enhance(strip);
    mark();
    return g;
  }

  function sidePanel(...rows) {
    const side = el("div", "eo-ribbon-gallery-side");
    for (const row of rows) if (row) side.appendChild(row);
    return side;
  }

  function buildTransitionGroup() {
    const select = byId("slide-transition-select");
    const g = galleryGroup("eo-ribbon-transition-gallery", "화면 전환");
    const strip = el("div", "eo-ribbon-gallery");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "화면 전환 효과");
    const tiles = [];
    const options = select ? Array.from(select.querySelectorAll?.("option") || select.options || []) : [];
    function mark() {
      const value = select?.value || "none";
      for (const tile of tiles) {
        const on = tile.dataset.transition === value;
        tile.classList.toggle("selected", on);
        tile.setAttribute("aria-pressed", String(on));
      }
    }
    for (const opt of options) {
      const tile = el("button", "eo-ribbon-gallery-tile");
      tile.type = "button";
      tile.dataset.transition = opt.value;
      tile.title = opt.textContent.trim();
      tile.setAttribute("aria-label", opt.textContent.trim());
      tile.setAttribute("aria-pressed", "false");
      tile.appendChild(iconSlot("view-slide-show"));
      tile.appendChild(el("span", "eo-ribbon-gallery-caption", opt.textContent.trim()));
      tile.addEventListener("click", () => {
        if (!select) return;
        select.value = opt.value;
        fire(select, "change");
        host.__EASYOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
        mark();
      });
      tiles.push(tile);
      strip.appendChild(tile);
    }
    select?.addEventListener("change", mark);
    const timing = el("div", "eo-ribbon-timing");
    const label = el("span", "eo-ribbon-field-label", "지속 시간");
    const input = el("input", "eo-ribbon-time-input");
    input.type = "number";
    input.id = "slide-ribbon-transition-duration";
    input.min = "0";
    input.max = "60";
    input.step = "0.25";
    input.setAttribute("aria-label", "전환 지속 시간 (초)");
    input.value = "2.00";
    input.addEventListener("change", () => {
      const seconds = Math.max(0, Math.min(60, Number(input.value) || 0));
      input.value = seconds.toFixed(2);
      const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
      const slide = canvas?.currentSlide?.();
      if (!slide) return;
      slide.transitionMs = Math.round(seconds * 1000);
      canvas.render?.();
    });
    const unit = el("span", "eo-ribbon-field-label", "초");
    timing.appendChild(label);
    timing.appendChild(input);
    timing.appendChild(unit);
    const detail = makeInsetButton("eo-ribbon-text-btn", "효과 옵션", null, "효과 옵션…");
    detail.textContent = "효과 옵션…";
    detail.addEventListener("click", () => clickMenu('.md-item[data-kinds="SLIDE"][data-slide-act="transition-dialog"]'));
    const applyAll = makeInsetButton("eo-ribbon-text-btn", "모두 적용", null, "모두 적용");
    applyAll.textContent = "모두 적용";
    applyAll.addEventListener("click", () => {
      const effect = select?.value || "none";
      const seconds = Math.max(0, Math.min(60, Number(input.value) || 0));
      host.__EASYOFFICE_SLIDE_TRANSITION_API__?.applyAll?.(effect, Math.round(seconds * 1000));
    });
    const actions = el("div", "eo-ribbon-gallery-actions");
    actions.appendChild(detail);
    actions.appendChild(applyAll);
    g.appendChild(strip);
    g.appendChild(sidePanel(timing, actions));
    enhance(strip);
    enhance(timing);
    mark();
    return g;
  }

  function buildAnimationGroup() {
    const g = galleryGroup("eo-ribbon-animation-gallery", "애니메이션");
    const strip = el("div", "eo-ribbon-gallery");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "애니메이션 효과");
    const effects = [
      ["none", "없음"], ["appear", "나타내기"], ["fade", "페이드"], ["fly", "날아오기"], ["wipe", "닦아내기"],
      ["zoom", "확대"], ["shape", "도형"], ["wheel", "바퀴"], ["split", "분할"], ["float", "올라오기"],
      ["blinds", "블라인드"], ["checkerboard", "체커보드"], ["wedge", "쐐기"], ["swivel", "회전 축"], ["bounce", "바운스"],
    ];
    for (const [effect, label] of effects) {
      const tile = el("button", "eo-ribbon-gallery-tile");
      tile.type = "button";
      tile.dataset.effect = effect;
      tile.title = label;
      tile.setAttribute("aria-label", label);
      tile.appendChild(iconSlot("view-slide-show"));
      tile.appendChild(el("span", "eo-ribbon-gallery-caption", label));
      tile.addEventListener("click", () => {
        if (effect === "none") {
          const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
          canvas?.mutateWithUndo?.(() => {
            const slide = canvas.currentSlide?.();
            if (!slide || !Array.isArray(slide.anims) || slide.anims.length === 0) return false;
            slide.anims = [];
            return true;
          });
          return;
        }
        host.__EASYOFFICE_SLIDE_RUN_ACT__?.("anim:entrance:" + effect);
      });
      strip.appendChild(tile);
    }
    const timing = el("div", "eo-ribbon-timing");
    const makeTime = (id, label) => {
      const wrap = el("span", "eo-ribbon-timing-field");
      wrap.appendChild(el("span", "eo-ribbon-field-label", label));
      const input = el("input", "eo-ribbon-time-input");
      input.type = "number";
      input.id = id;
      input.min = "0";
      input.max = "60";
      input.step = "0.25";
      input.setAttribute("aria-label", label + " (초)");
      wrap.appendChild(input);
      return { wrap, input };
    };
    const dur = makeTime("slide-ribbon-anim-duration", "재생 시간");
    dur.input.value = "0.50";
    const delay = makeTime("slide-ribbon-anim-delay", "지연");
    delay.input.value = "0.00";
    const applyTime = () => {
      const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
      const ms = (input) => Math.round(Math.max(0, Math.min(60, Number(input.value) || 0)) * 1000);
      const durationMs = ms(dur.input);
      const delayMs = ms(delay.input);
      dur.input.value = (durationMs / 1000).toFixed(2);
      delay.input.value = (delayMs / 1000).toFixed(2);
      if (!canvas) return;
      const ok = canvas.mutateWithUndo?.(() => {
        const slide = canvas.currentSlide?.();
        const anims = slide?.anims || [];
        const last = anims[anims.length - 1];
        if (!last) return false;
        last.durationMs = durationMs;
        last.delayMs = delayMs;
        return true;
      });
      if (!ok) {
        const fb = byId("status-command-feedback");
        if (fb) fb.textContent = "애니메이션을 먼저 추가하세요";
      }
    };
    dur.input.addEventListener("change", applyTime);
    delay.input.addEventListener("change", applyTime);
    const startWrap = el("span", "eo-ribbon-timing-field");
    startWrap.appendChild(el("span", "eo-ribbon-field-label", "시작"));
    const startSelect = el("select", "sb-combo eo-ribbon-select");
    startSelect.id = "slide-ribbon-anim-start";
    startSelect.setAttribute("aria-label", "애니메이션 시작");
    fillSelect(startSelect, [["onClick", "클릭할 때"], ["withPrevious", "이전 효과와 함께"], ["afterPrevious", "이전 효과 다음에"]], "onClick");
    startSelect.addEventListener("change", () => {
      const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
      const next = startSelect.value || "onClick";
      canvas?.mutateWithUndo?.(() => {
        const anims = canvas.currentSlide?.()?.anims || [];
        const last = anims[anims.length - 1];
        if (!last) return false;
        last.start = next;
        return true;
      });
      if (!canvas?.currentSlide?.()?.anims?.length) {
        const fb = byId("status-command-feedback");
        if (fb) fb.textContent = "애니메이션을 먼저 추가하세요";
      }
    });
    startWrap.appendChild(startSelect);
    timing.appendChild(dur.wrap);
    timing.appendChild(delay.wrap);
    timing.appendChild(startWrap);
    const detail = makeInsetButton("eo-ribbon-text-btn", "애니메이션 창", null, "애니메이션 창…");
    detail.textContent = "애니메이션 창…";
    detail.addEventListener("click", () => clickMenu('.md-item[data-kinds="SLIDE"][data-slide-act="anim-pane"]'));
    g.appendChild(strip);
    g.appendChild(sidePanel(timing, detail));
    enhance(startWrap);
    enhance(strip);
    enhance(timing);
    return g;
  }

  function attachAnimationCopy(body) {
    const btn = byId("btn-slide-anim-painter");
    if (!btn) return;
    const row = body.querySelector(".eo-ribbon-tab-group .eo-ribbon-tab-group-row");
    if (!row) return;
    const label = btn.querySelector(".eo-ribbon-btn-label");
    if (label) label.textContent = "애니메이션\n복사";
    const optionBtn = [...row.querySelectorAll(".eo-ribbon-btn")].find((b) => b.getAttribute("aria-label") === "옵션");
    row.insertBefore(btn, optionBtn || null);
    host.__EASYOFFICE_ICONS__?.applyIcons?.(document, btn);
  }

  function decorateTab(module, key, body) {
    if (module !== "SLIDE" || !body) return;
    if (key === "design") body.appendChild(buildThemeGallery());
    else if (key === "transition") body.appendChild(buildTransitionGroup());
    else if (key === "animation") {
      body.appendChild(buildAnimationGroup());
      attachAnimationCopy(body);
    }
  }

  function apply(module, tab) {
    currentModule = module;
    currentTab = tab || "home";
    const eligible = module === "DOC" || module === "SHEET" || module === "SLIDE";
    const home = eligible && currentTab === "home";
    if (module === "DOC" && home) ensureDoc();
    else parkDoc();
    if (module === "SHEET" && home) ensureSheet();
    if (module === "SLIDE" && home) {
      ensureSlide();
      attachSizeMenu(byId("slide-font-size-input"));
    }
    if (eligible) {
      syncSheetFormatButtons();
      if (home) host.__EASYOFFICE_RIBBON_TABS__?.syncClipboardLabels?.();
    }
    for (const id of ["doc-textcolor-host", "doc-highlight-host", "sheet-fill-host", "sheet-font-color-host", "slide-textcolor-host"]) {
      byId(id)?.classList.add("tb-split");
    }
    host.__EASYOFFICE_TOOLBAR_SCROLL__?.refreshAll?.(document);
    host.__EASYOFFICE_RIBBON_TABS__?.apply?.(eligible ? module : null, currentTab);
  }

  host.__EASYOFFICE_RIBBON_HOME__ = { apply, decorateTab, syncSheetFormatButtons, attachSizeMenu, SIZE_LIST };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
