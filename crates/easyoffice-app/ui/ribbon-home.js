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
    ["star5", "별", "shape-star"], ["callout", "설명 상자", "shape-callout"],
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

  function menuItemRow(label, options = {}) {
    const item = el("button", "md-item eo-ribbon-popup-item");
    item.type = "button";
    item.setAttribute("role", options.checked === undefined ? "menuitem" : "menuitemradio");
    if (options.checked !== undefined) item.setAttribute("aria-checked", String(Boolean(options.checked)));
    if (options.icon) item.appendChild(iconSlot(options.icon));
    item.appendChild(el("span", "md-label", label));
    if (options.shortcut) item.appendChild(el("span", "md-shortcut", options.shortcut));
    return item;
  }

  function popupMenu(btn, build) {
    const menu = el("div", "eo-ribbon-popup-menu");
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    let open = false;
    const outside = (ev) => {
      if (!menu.contains(ev.target) && !btn.contains(ev.target)) close();
    };
    function close() {
      if (!open) return;
      open = false;
      menu.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", outside, true);
    }
    function show() {
      if (open) return close();
      menu.textContent = "";
      build(menu, close);
      enhance(menu);
      menu.hidden = false;
      open = true;
      btn.setAttribute("aria-expanded", "true");
      const screenRect = (node) => host.__EASYOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
      const rect = screenRect(btn);
      if (rect && rect.width >= 0) {
        menu.style.position = "fixed";
        menu.style.inset = "auto";
        menu.style.margin = "0";
        menu.style.left = Math.round(rect.left) + "px";
        menu.style.top = Math.round(rect.bottom + 2) + "px";
        menu.style.zIndex = "12000";
      }
      document.addEventListener("mousedown", outside, true);
    }
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");
    btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
    btn.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      show();
    });
    return { close };
  }

  function menuButton(label, icon, build, className = "eo-home-icon-btn") {
    const btn = makeInsetButton(className, label, icon, label);
    addCaret(btn);
    popupMenu(btn, build);
    return btn;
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

  function sep() {
    const node = el("span", "eo-home-sep");
    node.setAttribute("aria-hidden", "true");
    return node;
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

  const homeExtras = host.__EASYOFFICE_RIBBON_HOME_EXTRAS__?.({
    SIZE_LIST, document, el, byId, fire, iconSlot, clickMenu, enhance, groupEl, makeInsetButton,
  });
  const attachSizeMenu = homeExtras?.attachSizeMenu || (() => {});
  const buildThemeGallery = homeExtras?.buildThemeGallery || (() => null);
  const buildTransitionGroup = homeExtras?.buildTransitionGroup || (() => null);

  // ---- DOC 홈 ------------------------------------------------------------------------------------
  function ensureDoc() {
    if (docState) {
      if (docState.fieldGrid.parentNode !== docState.fontGroup) docState.fontTop.appendChild(docState.fieldGrid);
      return docState;
    }
    const styleBar = byId("doc-style-bar");
    const iconBar = byId("icon-toolbar");
    const track = trackOf(iconBar);
    const fieldGrid = styleBar?.querySelector(".sb-field-grid");
    if (!track || !fieldGrid) return null;
    host.__EASYOFFICE_RIBBON_TABS__?.ensureClipboard?.(iconBar, "DOC");
    const moved = [];
    const move = (node) => {
      if (!node) return null;
      moved.push({ node, parent: node.parentNode, next: node.nextSibling });
      return node;
    };
    const ctl = () => host.__EASYOFFICE_DOC_RUNS_CONTROLLER__;
    const fx = () => host.__EASYOFFICE_DOC_TEXT_FX__;
    const docEnv = () => ({ document, editor: byId("doc-editor"), runs: ctl() });
    const caretButton = (label, build) => {
      const btn = el("button", "eo-home-split-arrow");
      btn.type = "button";
      btn.setAttribute("aria-label", label);
      btn.title = label;
      btn.appendChild(el("span", "eo-chevron"));
      popupMenu(btn, build);
      return btn;
    };
    const split = (node, label, build) => {
      const wrap = el("span", "tb-split eo-home-split");
      if (node) wrap.appendChild(move(node));
      wrap.appendChild(caretButton(label, build));
      return wrap;
    };
    const setSpacing = (twips) => ctl()?.applyPatch({ spacing: twips || null });
    const fxPatch = (key, value) => ({ textfx: { mask: fx().maskOf([key]), value: fx().pack({ [key === "ulstyle" ? "underline" : "emphasis"]: value }) } });

    const fontGroup = groupEl("eo-home-doc-font", "글꼴");
    const fontTop = el("div", "eo-home-group-row eo-home-doc-top");
    const fontBottom = el("div", "eo-home-group-row eo-home-doc-bottom");
    fontGroup.appendChild(fontTop);
    fontGroup.appendChild(fontBottom);
    const orig = { parent: fieldGrid.parentNode, next: fieldGrid.nextSibling };
    const firstGroup = track.querySelector(".tb-group");
    if (firstGroup && firstGroup.parentNode) firstGroup.parentNode.insertBefore(fontGroup, firstGroup.nextSibling);
    else track.appendChild(fontGroup);
    fieldGrid.classList.add("eo-home-doc-fields");
    fontTop.appendChild(fieldGrid);

    attachSizeMenu(byId("doc-font-size-input"));

    const up = makeInsetButton("eo-home-icon-btn", "글꼴 크기 크게", "font-size-up", "글꼴 크기 크게");
    up.id = "btn-doc-home-size-up";
    up.addEventListener("click", () => byId("btn-size-up")?.click());
    const down = makeInsetButton("eo-home-icon-btn", "글꼴 크기 작게", "font-size-down", "글꼴 크기 작게");
    down.id = "btn-doc-home-size-down";
    down.addEventListener("click", () => byId("btn-size-down")?.click());
    fieldGrid.appendChild(up);
    fieldGrid.appendChild(down);

    const fontDialogBtn = makeInsetButton("eo-home-icon-btn", "글꼴", "font-dialog", "글꼴");
    fontDialogBtn.addEventListener("click", () => clickMenu('.md-item[data-kinds="DOC"][data-studio-menu-cmd="font-dialog"]'));

    const enclosedBtn = makeInsetButton("eo-home-icon-btn", "원문자", "enclosed-character", "원문자");
    enclosedBtn.addEventListener("click", () => {
      document.querySelector('#icon-toolbar [data-studio-cmd="mod-symbol"]')?.click();
      const subset = byId("symbol-subset-select");
      if (subset) {
        subset.value = "enclosed";
        fire(subset, "change");
      }
    });

    const caseBtn = menuButton("대/소문자 바꾸기", "text-case-symbol", (menu, close) => {
      for (const [cmd, label] of [["text-case-sentence", "문장의 첫 글자를 대문자로"], ["text-case-lower", "소문자로"], ["text-case-upper", "대문자로"], ["text-case-title", "각 단어의 첫 글자를 대문자로"], ["text-case-toggle", "대/소문자 바꾸기"]]) {
        const item = menuItemRow(label);
        item.addEventListener("click", () => { close(); clickMenu(`.md-item[data-studio-menu-cmd="${cmd}"]`); });
        menu.appendChild(item);
      }
    });
    fieldGrid.appendChild(sep());
    fieldGrid.appendChild(fontDialogBtn);
    fieldGrid.appendChild(enclosedBtn);
    fieldGrid.appendChild(caseBtn);

    const underlineMenu = (menu, close) => {
      const state = ctl()?.getState() || {};
      const current = fx().parts(state.textfx || 0).underline;
      for (const [value, label] of [[0, "실선"], [2, "이중 실선"], [3, "굵은 실선"], [4, "점선"], [5, "굵은 점선"], [6, "파선"], [7, "굵은 파선"], [14, "물결선"], [15, "굵은 물결선"]]) {
        const item = menuItemRow(label, { checked: current === value });
        item.addEventListener("click", () => {
          close();
          ctl()?.applyPatch({ underline: true, ...fxPatch("ulstyle", value) });
        });
        menu.appendChild(item);
      }
      const none = menuItemRow("밑줄 없음", { checked: !state.underline && current === 0 });
      none.addEventListener("click", () => { close(); ctl()?.applyPatch({ underline: null, ...fxPatch("ulstyle", 0) }); });
      menu.insertBefore(none, menu.firstChild);
    };
    const strikeMenu = (menu, close) => {
      const state = ctl()?.getState() || {};
      const double = fx().parts(state.textfx || 0).doubleStrike;
      const single = menuItemRow("취소선", { checked: Boolean(state.strike) && !double });
      single.addEventListener("click", () => { close(); ctl()?.toggle("strike"); });
      const twice = menuItemRow("이중 취소선", { checked: double });
      twice.addEventListener("click", () => { close(); ctl()?.applyPatch(double ? { textfx: { mask: fx().maskOf(["dstrike"]), value: 0 } } : { strike: null, ...fxPatch("dstrike", 1) }); });
      menu.appendChild(single);
      menu.appendChild(twice);
    };

    fontBottom.appendChild(move(byId("btn-stylebar-bold")));
    fontBottom.appendChild(move(byId("btn-stylebar-italic")));
    fontBottom.appendChild(split(byId("btn-stylebar-underline"), "밑줄 스타일", underlineMenu));
    fontBottom.appendChild(split(byId("btn-stylebar-strike"), "취소선 스타일", strikeMenu));
    fontBottom.appendChild(sep());
    fontBottom.appendChild(move(byId("btn-stylebar-sub")));
    fontBottom.appendChild(move(byId("btn-stylebar-sup")));
    fontBottom.appendChild(sep());
    fontBottom.appendChild(move(byId("doc-textcolor-host")));
    fontBottom.appendChild(move(byId("doc-highlight-host")));

    const emphasisBtn = menuButton("강조점", "emphasis-dot", (menu, close) => {
      const state = ctl()?.getState() || {};
      const current = fx().parts(state.textfx || 0).emphasis;
      for (const [value, label] of [[0, "없음"], [1, "점"], [2, "쉼표"], [3, "동그라미"], [4, "자리표시자"]]) {
        const item = menuItemRow(label, { checked: current === value });
        item.addEventListener("click", () => { close(); ctl()?.applyPatch(fxPatch("emphasis", value)); });
        menu.appendChild(item);
      }
    });
    fontBottom.appendChild(emphasisBtn);

    const effectsBtn = menuButton("텍스트 효과", "text-effects-glow", (menu, close) => {
      const state = ctl()?.getState() || {};
      const toggle = (key, label, on) => {
        const item = menuItemRow(label, { checked: Boolean(on) });
        item.addEventListener("click", () => { close(); ctl()?.applyPatch({ [key]: on ? null : true }); });
        menu.appendChild(item);
      };
      toggle("tshadow", "그림자", state.tshadow);
      toggle("treflect", "반사", state.treflect);
      const glow = menuItemRow("광선", { checked: Boolean(state.tglow) });
      glow.addEventListener("click", () => { close(); ctl()?.applyPatch({ tglow: state.tglow ? null : "5B9BD5" }); });
      menu.appendChild(glow);
      const outline = menuItemRow("윤곽선", { checked: Boolean(state.toutline) });
      outline.addEventListener("click", () => { close(); ctl()?.applyPatch(state.toutline ? { toutline: null, toutlinew: null } : { toutline: "4472C4", toutlinew: 4 }); });
      menu.appendChild(outline);
      const dialog = menuItemRow("텍스트 효과 및 타이포그래피…");
      dialog.addEventListener("click", () => { close(); clickMenu('.md-item[data-studio-menu-cmd="format-text-effects"]'); });
      menu.appendChild(dialog);
    });
    fontBottom.appendChild(effectsBtn);

    const clearBtn = makeInsetButton("eo-home-icon-btn", "모든 서식 지우기", "pen-clear", "모든 서식 지우기");
    clearBtn.addEventListener("click", () => clickMenu('.md-item[data-studio-menu-cmd="format-clear"]'));
    fontBottom.appendChild(clearBtn);

    const paraGroup = groupEl("eo-home-doc-para", "단락");
    const paraTop = el("div", "eo-home-group-row eo-home-doc-top");
    const paraBottom = el("div", "eo-home-group-row eo-home-doc-bottom");
    paraGroup.appendChild(paraTop);
    paraGroup.appendChild(paraBottom);
    track.appendChild(paraGroup);

    const toolButton = (cmd) => track.querySelector(`.eo-home-doc-para [data-studio-cmd="${cmd}"]`) || byId("icon-toolbar")?.querySelector(`[data-studio-cmd="${cmd}"]`);
    const bullet = move(toolButton("para-bullet"));
    if (bullet) { addCaret(bullet); paraTop.appendChild(bullet); }
    const numbered = move(toolButton("para-numbering"));
    if (numbered) { addCaret(numbered); paraTop.appendChild(numbered); }
    const multilevelBtn = menuButton("다단계 목록", "list-multilevel", (menu, close) => {
      const item = menuItemRow("다단계 목록…");
      item.addEventListener("click", () => { close(); clickMenu('.md-item[data-studio-menu-cmd="para-multilevel-list"]'); });
      menu.appendChild(item);
    });
    paraTop.appendChild(multilevelBtn);
    paraTop.appendChild(sep());
    const indentOut = move(toolButton("indent-out"));
    if (indentOut) paraTop.appendChild(indentOut);
    const indentIn = move(toolButton("indent-in"));
    if (indentIn) { addCaret(indentIn); paraTop.appendChild(indentIn); paraTop.appendChild(sep()); }

    const shadingBtn = menuButton("단락 음영", "shading", (menu, close) => {
      const none = menuItemRow("색 없음");
      none.addEventListener("click", () => { close(); host.__EASYOFFICE_DOC_PARA_BORDER__?.applyLook?.(docEnv(), { shade: "" }); });
      menu.appendChild(none);
      for (const [hex, label] of [["FFF2CC", "노란색"], ["DEEBF7", "파란색"], ["E2EFDA", "녹색"], ["FCE4D6", "주황색"], ["E7E6E6", "회색"]]) {
        const item = menuItemRow(label);
        item.addEventListener("click", () => { close(); host.__EASYOFFICE_DOC_PARA_BORDER__?.applyLook?.(docEnv(), { shade: hex }); });
        menu.appendChild(item);
      }
    });
    paraTop.appendChild(shadingBtn);

    const line = { style: "single", eighths: 4, color: "", space: 1 };
    const bordersBtn = menuButton("단락 테두리", "para-borders", (menu, close) => {
      for (const [label, sides] of [["모든 테두리", ["top", "bottom", "left", "right"]], ["아래쪽 테두리", ["bottom"]], ["위쪽 테두리", ["top"]], ["테두리 없음", []]]) {
        const item = menuItemRow(label);
        item.addEventListener("click", () => {
          close();
          const borders = Object.fromEntries(sides.map((side) => [side, { ...line }]));
          host.__EASYOFFICE_DOC_PARA_BORDER__?.applyLook?.(docEnv(), { borders });
        });
        menu.appendChild(item);
      }
      const dialog = menuItemRow("테두리 및 음영…");
      dialog.addEventListener("click", () => { close(); clickMenu('.md-item[data-studio-menu-cmd="format-borders"]'); });
      menu.appendChild(dialog);
    });
    paraTop.appendChild(bordersBtn);
    paraTop.appendChild(sep());

    const dirBtn = makeInsetButton("eo-home-icon-btn", "텍스트 방향", "text-direction", "텍스트 방향");
    dirBtn.addEventListener("click", () => host.__EASYOFFICE_COMMAND_REGISTRY__?.run?.("doc.text-direction"));
    paraTop.appendChild(dirBtn);

    for (const id of ["btn-align-left", "btn-align-center", "btn-align-right", "btn-align-justify", "btn-align-distribute"]) {
      const btn = move(byId(id));
      if (btn) paraBottom.appendChild(btn);
    }
    paraBottom.appendChild(sep());

    const charSpacingBtn = menuButton("문자 간격", "character-spacing", (menu, close) => {
      const state = ctl()?.getState() || {};
      const current = state.spacing || 0;
      for (const [twips, label] of [[-30, "매우 좁게"], [-10, "좁게"], [0, "보통"], [10, "넓게"], [30, "매우 넓게"]]) {
        const item = menuItemRow(label, { checked: current === twips });
        item.addEventListener("click", () => { close(); setSpacing(twips); });
        menu.appendChild(item);
      }
      const font = menuItemRow("글꼴…");
      font.addEventListener("click", () => { close(); clickMenu('.md-item[data-kinds="DOC"][data-studio-menu-cmd="font-dialog"]'); });
      menu.appendChild(font);
    });
    paraBottom.appendChild(charSpacingBtn);
    paraBottom.appendChild(sep());

    const lineSpacingBtn = menuButton("줄 간격", "line-spacing", (menu, close) => {
      const select = byId("doc-linespacing-select");
      for (const opt of select?.options || []) {
        const item = menuItemRow(opt.textContent || opt.value, { checked: select.value === opt.value });
        item.addEventListener("click", () => { close(); select.value = opt.value; fire(select, "change"); });
        menu.appendChild(item);
      }
    });
    paraBottom.appendChild(lineSpacingBtn);

    const paraSpacingButton = (label, icon, id, rowLabel) => {
      const btn = makeInsetButton("eo-home-icon-btn", label, icon, label);
      popupMenu(btn, (menu, close) => {
        const form = el("div", "eo-ribbon-popup-form");
        const row = el("label", "eo-ribbon-popup-row", rowLabel);
        const input = el("input", "eo-ribbon-popup-input");
        input.type = "number";
        input.min = "0";
        input.max = "400";
        input.step = "1";
        input.value = byId(id)?.value || "0";
        input.addEventListener("change", () => {
          const origInput = byId(id);
          if (origInput) { origInput.value = input.value; fire(origInput, "change"); }
        });
        row.appendChild(input);
        form.appendChild(row);
        menu.appendChild(form);
        const dialog = menuItemRow("단락…");
        dialog.addEventListener("click", () => { close(); clickMenu('.md-item[data-kinds="DOC"][data-studio-menu-cmd="para-dialog"]'); });
        menu.appendChild(dialog);
      });
      return btn;
    };
    paraBottom.appendChild(paraSpacingButton("단락 앞 간격", "paragraph-spacing", "doc-space-before-input", "단락 앞"));
    paraBottom.appendChild(paraSpacingButton("단락 뒤 간격", "paragraph-spacing-after", "doc-space-after-input", "단락 뒤"));

    const galleryGroup = groupEl("eo-home-doc-styles", "스타일");
    const galleryWrap = el("div", "eo-style-gallery-wrap");
    const gallery = el("div", "eo-style-gallery");
    gallery.setAttribute("role", "group");
    gallery.setAttribute("aria-label", "스타일 갤러리");
    const tiles = [];
    const scrollButtons = [];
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
          if (input) { input.value = "0"; fire(input, "change"); }
        }
        const ls = byId("doc-linespacing-select");
        if (ls) { ls.value = "100"; fire(ls, "change"); }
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
    const stepTiles = (dir) => {
      gallery.scrollLeft += dir * Math.max(72, Math.round(gallery.clientWidth * 0.7));
    };
    const makeScrollButton = (label, iconName, action) => {
      const btn = el("button", "eo-style-gallery-scroll");
      btn.type = "button";
      btn.setAttribute("aria-label", label);
      btn.title = label;
      btn.dataset.action = action;
      const slot = el("span", "eo-style-gallery-scroll-icon");
      slot.dataset.icon = iconName;
      slot.setAttribute("aria-hidden", "true");
      btn.appendChild(slot);
      btn.addEventListener("click", () => {
        if (action === "up") stepTiles(-1);
        else if (action === "down") stepTiles(1);
        else if (action === "menu") {
          const rect = btn.getBoundingClientRect();
          const menu = byId("eo-style-gallery-menu") || el("div", "eo-ribbon-gallery-menu");
          menu.id = "eo-style-gallery-menu";
          menu.className = "menu-dropdown eo-ribbon-gallery-menu";
          menu.setAttribute("role", "menu");
          menu.textContent = "";
          for (const style of DOC_STYLES) {
            const item = el("button", "md-item");
            item.type = "button";
            item.setAttribute("role", "menuitem");
            item.appendChild(el("span", "md-label", style.label));
            item.addEventListener("click", () => { menu.hidden = true; applyStyle(style.name); });
            menu.appendChild(item);
          }
          if (!menu.parentNode) document.body.appendChild(menu);
          menu.hidden = false;
          menu.style.position = "fixed";
          menu.style.inset = "auto";
          menu.style.left = Math.round(rect.left) + "px";
          menu.style.top = Math.round(rect.bottom + 2) + "px";
          menu.style.zIndex = "12000";
        }
      });
      scrollButtons.push(btn);
      return btn;
    };
    const scrollCol = el("div", "eo-style-gallery-scroll-col");
    scrollCol.appendChild(makeScrollButton("스타일 위로", "chevron-up", "up"));
    scrollCol.appendChild(makeScrollButton("스타일 아래로", "chevron-down", "down"));
    scrollCol.appendChild(makeScrollButton("모든 스타일 펼치기", "chevron-down", "menu"));
    galleryWrap.appendChild(gallery);
    galleryWrap.appendChild(scrollCol);
    galleryGroup.appendChild(galleryWrap);
    track.appendChild(galleryGroup);

    const strip = el("div", "eo-home-doc-strip");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "빠른 실행");
    strip.title = "빠른 실행";
    const stripButton = (id, label, icon, action) => {
      const btn = makeInsetButton("eo-home-strip-btn", label, icon, label);
      btn.id = id;
      btn.addEventListener("click", action);
      strip.appendChild(btn);
      return btn;
    };
    stripButton("btn-doc-home-proof", "맞춤법 및 문법 검사", "spell-check", () => host.__EASYOFFICE_COMMAND_REGISTRY__?.run?.("doc.spell-check"));
    const translateBtn = stripButton("btn-doc-home-translate", "번역", "translate", () => host.__EASYOFFICE_COMMAND_REGISTRY__?.run?.("doc.translate"));
    translateBtn.appendChild(el("span", "eo-home-strip-arrow"));
    stripButton("btn-doc-home-ribbon-collapse", "리본 접기", "ribbon-collapse", () => {
      host.__EASYOFFICE_COMMAND_REGISTRY__?.run?.("doc.view-ribbon");
    });
    track.appendChild(strip);
    const app = byId("app");
    if (app && !byId("btn-ribbon-expand")) {
      const expand = makeInsetButton("eo-ribbon-expand", "리본 펼치기", "chevron-down", "리본 펼치기");
      expand.id = "btn-ribbon-expand";
      expand.hidden = true;
      expand.addEventListener("click", () => host.__EASYOFFICE_COMMAND_REGISTRY__?.run?.("doc.view-ribbon"));
      app.appendChild(expand);
      host.__EASYOFFICE_ICONS__?.applyIcons?.(document, expand);
    }
    byId("doc-style-select")?.addEventListener("change", syncTiles);
    document.addEventListener("selectionchange", syncTiles);

    const clipGroup = track.querySelector(".eo-home-clipboard");
    const side = clipGroup?.querySelector(".eo-home-clipboard-side");
    if (side) {
      const commands = [...side.querySelectorAll(".eo-home-clipboard-command")];
      const shown = commands.filter((btn) => !btn.hidden && !btn.closest("[hidden]"));
      const kept = commands.filter((btn) => !shown.includes(btn));
      const rows = shown.map((btn) => {
        const row = el("div", "eo-home-clipboard-row");
        row.appendChild(btn);
        return row;
      });
      if (kept.length) {
        const row = rows[rows.length - 1] || el("div", "eo-home-clipboard-row");
        for (const btn of kept) row.appendChild(btn);
        if (!rows.length) rows.push(row);
      }
      side.replaceChildren(...rows);
    }

    for (const g of track.querySelectorAll(":scope > .tb-group")) {
      if (g === clipGroup || g === fontGroup || g === paraGroup || g === galleryGroup) continue;
      g.dataset.eoHomeHide = "DOC";
    }
    docState = { fieldGrid, orig, fontGroup, fontTop, paraGroup, galleryGroup, syncTiles, moved };
    enhance(track);
    syncTiles();
    return docState;
  }

  function parkDoc() {
    if (!docState) return;
    const { fieldGrid, orig, fontGroup, fontTop, moved } = docState;
    if (fieldGrid.parentNode === fontTop && orig.parent) {
      if (orig.next && orig.next.parentNode === orig.parent) orig.parent.insertBefore(fieldGrid, orig.next);
      else orig.parent.appendChild(fieldGrid);
    }
    for (const entry of [...moved].reverse()) {
      if (!entry.node) continue;
      if (entry.next && entry.next.parentNode === entry.parent) entry.parent.insertBefore(entry.node, entry.next);
      else if (entry.parent) entry.parent.appendChild(entry.node);
    }
    fieldGrid.classList.remove("eo-home-doc-fields");
    if (fieldGrid.parentNode === fontGroup) fontGroup.appendChild(fieldGrid);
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
    for (const [label, icon, act] of [["삽입", "cell-insert", "cell-insert"], ["삭제", "cell-delete", "cell-delete"], ["서식", "cell-format-home", "dialog"]]) {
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
      const merge = makeButton("eo-home-btn eo-home-btn-compact", "셀 병합", "merge-cells", "셀 병합");
      merge.id = "btn-sheet-home-merge";
      merge.addEventListener("click", () => clickMenu('.md-item[data-kinds="SHEET"][data-sheet-act="merge"]'));
      alignGroup.insertBefore(merge, alignGroup.querySelector('[data-sheet-look="wrap"]') || null);
    }

    const autosumGroup = [...track.querySelectorAll(":scope > .tb-group")].find((g) => g.querySelector("#btn-sheet-autosum"));
    if (autosumGroup) {
      const cf = makeButton("eo-home-btn eo-home-btn-compact", "조건부 서식", "conditional-format", "조건부 서식");
      cf.id = "btn-sheet-home-cf";
      addCaret(cf);
      cf.addEventListener("click", () => clickMenu('.md-item[data-sheet-cf="new"]'));
      const sort = makeButton("eo-home-btn eo-home-btn-compact", "정렬", "sort-az", "정렬");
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
    const orderBack = makeInsetButton("eo-home-icon-btn", "뒤로 보내기", "layout-backward", "뒤로 보내기");
    orderBack.addEventListener("click", () => host.__EASYOFFICE_SLIDE_CONTEXT_MENU__?.runCanvasAction?.("send-backward"));
    const orderFront = makeInsetButton("eo-home-icon-btn", "앞으로 가져오기", "layout-forward", "앞으로 가져오기");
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

  // ---- C06·C28 탭 껍데기: 테마·화면 전환 리본 갤러리는 ribbon-home-extras.js가 만든다 ------------
  function decorateTab(module, key, body) {
    if (module !== "SLIDE" || !body) return;
    if (key === "design") body.appendChild(buildThemeGallery());
    else if (key === "transition") body.appendChild(buildTransitionGroup());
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
