(function (host) {
  "use strict";

  // 4단계 나머지 리본 탭(C06·C28·C29): 삽입·레이아웃·참조·검토·수식·데이터·디자인·화면 전환·애니메이션·
  // 슬라이드 쇼·보기 탭의 상태형 컨트롤(체크박스·함수 범주·차트 갤러리·모니터·시간 입력)을 붙이고,
  // 메뉴·상태바·리본의 기존 명령과 같은 상태를 공유한다. 명령 자체는 기존 구현을 호출한다.

  const document = host.document;
  if (!document) return;

  const CHART_TYPES = Object.freeze([
    ["column", "세로 막대형"], ["bar", "가로 막대형"], ["stock", "주식형"], ["radar", "표면형"],
    ["radar", "방사형"], ["line", "꺾은선형"], ["line", "영역형"], ["pie", "원형 또는 도넛형"], ["scatter", "분산형 또는 거품형"],
  ]);
  const RULER_KEY = "easyoffice.doc.rulerShown";
  // `module` is the module id ("DOC", "SHEET", "SLIDE", …) set by `apply`; "" until the first call.
  let current = { module: "", tab: "home" };
  let bound = false;
  let syncScheduled = false;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function iconSlot(name) {
    const span = el("span", "eo-ribbon-btn-icon");
    span.dataset.icon = name;
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  function enhance(root) {
    host.__EASYOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, root);
    host.__EASYOFFICE_ICONS__?.applyIcons?.(document, root);
  }

  function clickMenu(selector) {
    const nodes = [...document.querySelectorAll(selector)];
    const item = nodes.find((node) => !node.hidden && !node.closest("[hidden]")) || nodes[0];
    if (!item || item.disabled || item.getAttribute("aria-disabled") === "true") return false;
    item.click();
    return true;
  }

  function menuChecked(selector) {
    const nodes = [...document.querySelectorAll(selector)];
    const item = nodes.find((node) => !node.hidden && !node.closest("[hidden]")) || nodes[0];
    return item?.getAttribute("aria-checked") === "true";
  }

  function makeGroup(label, content, className) {
    const g = el("div", "eo-ribbon-tab-group" + (className ? " " + className : ""));
    g.setAttribute("role", "group");
    g.setAttribute("aria-label", label);
    g.title = label;
    const row = el("div", "eo-ribbon-tab-group-row");
    row.appendChild(content);
    g.appendChild(row);
    const labelEl = el("span", "eo-ribbon-tab-group-label", label);
    labelEl.setAttribute("aria-hidden", "true");
    g.appendChild(labelEl);
    return g;
  }

  function makeSelect(id, label, pairs, onChange) {
    const select = el("select", "sb-combo eo-ribbon-select");
    select.id = id;
    select.setAttribute("aria-label", label);
    for (const [value, text] of pairs) {
      const opt = el("option", "", text);
      opt.value = value;
      select.appendChild(opt);
    }
    select.addEventListener("change", () => onChange?.(select.value));
    return select;
  }

  function makeCheck(label, setting, onChange) {
    const wrap = el("label", "eo-ribbon-check");
    const input = el("input");
    input.type = "checkbox";
    input.dataset.eoRibbonSetting = setting;
    input.setAttribute("aria-label", label);
    input.addEventListener("change", () => onChange?.(input.checked));
    wrap.appendChild(input);
    wrap.appendChild(el("span", "", label));
    return { wrap, input };
  }

  function checkGrid(items, columns = false) {
    const grid = el("div", columns ? "eo-ribbon-check-cols" : "eo-ribbon-check-grid");
    for (const item of items) grid.appendChild(item.wrap);
    return grid;
  }

  function rulerShown() {
    const app = document.getElementById("app");
    if (app?.dataset?.docRuler === "hidden") return false;
    try {
      return host.localStorage?.getItem(RULER_KEY) !== "0";
    } catch {
      return true;
    }
  }

  function setRulerShown(shown) {
    const app = document.getElementById("app");
    if (app) {
      if (shown) delete app.dataset.docRuler;
      else app.dataset.docRuler = "hidden";
    }
    try {
      host.localStorage?.setItem(RULER_KEY, shown ? "1" : "0");
    } catch {
      // 저장소가 막히면 이번 창에서만 유지한다.
    }
    host.__EASYOFFICE_DOC_RUNS_CONTROLLER__?.syncRuler?.();
  }

  function toggleButton(target, shown) {
    const btn = document.querySelector(target);
    if (!btn) return;
    const pressed = btn.getAttribute("aria-pressed") === "true";
    if (pressed !== shown) btn.click();
  }

  function buildFunctionCategories() {
    const categories = host.__EASYOFFICE_SHEET_FN_DIALOG__?.CATEGORIES || [];
    const row = el("div", "eo-ribbon-fn-categories");
    for (const category of categories) {
      const btn = el("button", "eo-ribbon-btn");
      btn.type = "button";
      btn.dataset.eoRibbonTarget = "eo-action:fn-category:" + category.id;
      btn.dataset.fnCategory = category.id;
      btn.setAttribute("aria-label", category.label);
      btn.title = category.label;
      btn.appendChild(iconSlot(category.icon));
      btn.appendChild(el("span", "eo-ribbon-btn-label", category.label));
      btn.addEventListener("click", () => {
        host.__EASYOFFICE_SHEET_FN_DIALOG__?.open?.(category.id);
      });
      row.appendChild(btn);
    }
    return makeGroup("함수", row, "eo-ribbon-fn-group");
  }

  function buildChartGallery() {
    const strip = el("div", "eo-ribbon-gallery");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "차트 갤러리");
    for (const [type, label] of CHART_TYPES) {
      const tile = el("button", "eo-ribbon-gallery-tile eo-ribbon-chart-tile");
      tile.type = "button";
      tile.dataset.chartType = type;
      tile.title = label;
      tile.setAttribute("aria-label", label);
      tile.appendChild(iconSlot("chart-bar"));
      tile.appendChild(el("span", "eo-ribbon-gallery-caption", label));
      tile.addEventListener("click", () => {
        host.__EASYOFFICE_SHEET_CONTROLLER__?.openChartDialog?.(null, type);
      });
      strip.appendChild(tile);
    }
    const g = makeGroup("차트", strip, "eo-ribbon-gallery-group");
    return g;
  }

  function buildSheetFormulaExtras(body) {
    const categories = buildFunctionCategories();
    body.insertBefore(categories, body.firstChild);
    const select = makeSelect("sheet-ribbon-calc-mode", "계산 옵션", [
      ["auto", "자동"], ["autoNoTable", "데이터 테이블 제외 자동"], ["manual", "수동"],
    ], (value) => {
      const act = value === "manual" ? "calc-manual" : value === "autoNoTable" ? "calc-auto-no-table" : "calc-auto";
      clickMenu(`#menu-bar .md-item[data-sheet-act="${act}"]`);
      scheduleSync();
    });
    const wrap = makeGroup("계산 옵션", select);
    body.appendChild(wrap);
    enhance(wrap);
  }

  function buildSheetDataExtras(body) {
    const row = el("div", "eo-ribbon-action-row");
    for (const [label, icon, disabled] of [
      ["기존 연결", "link", true], ["모두 새로 고침", "history", false], ["연결", "link", true], ["속성", "settings", true],
    ]) {
      const btn = el("button", "eo-ribbon-btn");
      btn.type = "button";
      btn.dataset.eoRibbonTarget = "eo-action:" + (disabled ? "none" : "sheet-refresh");
      btn.setAttribute("aria-label", label);
      btn.title = label;
      if (disabled) btn.setAttribute("aria-disabled", "true");
      if (disabled) btn.disabled = true;
      btn.appendChild(iconSlot(icon));
      btn.appendChild(el("span", "eo-ribbon-btn-label", label));
      if (!disabled) {
        btn.addEventListener("click", () => {
          clickMenu('#menu-bar .md-item[data-sheet-act="calc-now"]');
        });
      }
      row.appendChild(btn);
    }
    const g = makeGroup("연결", row);
    body.insertBefore(g, body.firstChild);
    enhance(g);
  }

  function buildSheetViewChecks(body) {
    const checks = [
      makeCheck("눈금선", "sheet-gridlines", () => {
        clickMenu('#menu-bar .md-item[data-sheet-act="view-gridlines"]');
        scheduleSync();
      }),
      makeCheck("머리글", "sheet-headings", () => {
        clickMenu('#menu-bar .md-item[data-sheet-act="view-headings"]');
        scheduleSync();
      }),
      makeCheck("선택 셀 행/열 표시", "sheet-axis", (on) => {
        const pane = document.getElementById("pane-sheet");
        if (pane) pane.dataset.axisHighlight = on ? "on" : "off";
        scheduleSync();
      }),
      makeCheck("페이지 나누기", "sheet-page-breaks", (on) => {
        clickMenu(`#menu-bar .md-item[data-sheet-act="${on ? "view-page-break-preview" : "view-normal"}"]`);
        scheduleSync();
      }),
      makeCheck("0 값이 있는 셀에 0 표시", "sheet-zeros", (on) => {
        host.__EASYOFFICE_OFFICE_OPTIONS__?.setSheetShowZeros?.(on);
        scheduleSync();
      }),
    ];
    const g = makeGroup("보기 표시", checkGrid(checks, true));
    body.appendChild(g);
  }

  function buildDocViewChecks(body) {
    const checks = [
      makeCheck("눈금자", "doc-ruler", (on) => setRulerShown(on)),
      makeCheck("탭 문자", "doc-tab-marks", (on) => {
        host.__EASYOFFICE_DOC_OPTIONS__?.setTabMarks?.(on);
        scheduleSync();
      }),
      makeCheck("공백", "doc-space-marks", (on) => {
        toggleButton("#btn-toggle-ctrl-marks", on);
        scheduleSync();
      }),
      makeCheck("단락 기호", "doc-para-marks", (on) => {
        toggleButton("#btn-toggle-para-marks", on);
        scheduleSync();
      }),
      makeCheck("개체의 기준 위치", "doc-anchor-marks", (on) => {
        toggleButton("#btn-toggle-ctrl-marks", on);
        scheduleSync();
      }),
    ];
    const g = makeGroup("보기 표시", checkGrid(checks, true));
    body.appendChild(g);
  }

  function buildSlideSlideshowExtras(body) {
    const monitor = makeSelect("slide-ribbon-monitor", "모니터", [["auto", "자동"]], () => {});
    const skip = makeCheck("이전 슬라이드 이동 시 효과 생략", "slide-skip-back", (on) => {
      host.__EASYOFFICE_OFFICE_OPTIONS__?.setSlideSkipTransitionOnBack?.(on);
      scheduleSync();
    });
    const row = el("div", "eo-ribbon-slideshow-row");
    const selectWrap = el("span", "eo-ribbon-check-footer");
    selectWrap.appendChild(el("span", "eo-ribbon-field-label", "모니터"));
    selectWrap.appendChild(monitor);
    row.appendChild(selectWrap);
    row.appendChild(skip.wrap);
    const g = makeGroup("모니터", row);
    body.appendChild(g);
    enhance(g);
  }

  function buildSlideViewChecks(body) {
    const checks = [
      makeCheck("눈금자", "slide-ruler", (on) => {
        if (menuChecked('#menu-bar .md-item[data-slide-act="view-ruler"]') !== on) clickMenu('#menu-bar .md-item[data-slide-act="view-ruler"]');
        scheduleSync();
      }),
      makeCheck("눈금선", "slide-grid", (on) => {
        if (menuChecked('#menu-bar .md-item[data-slide-act="view-grid"]') !== on) clickMenu('#menu-bar .md-item[data-slide-act="view-grid"]');
        scheduleSync();
      }),
      makeCheck("안내선", "slide-guides", () => {
        clickMenu('#menu-bar .md-item[data-slide-act="view-guides"]');
        scheduleSync();
      }),
      makeCheck("도형 맞춤 시 스마트 가이드 표시", "slide-smart", (on) => {
        const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
        if (canvas?.isSnapEnabled?.() !== on) canvas?.toggleSnap?.();
        scheduleSync();
      }),
    ];
    const g = makeGroup("보기 표시", checkGrid(checks, true));
    body.appendChild(g);
  }

  function decorateTab(module, key, body) {
    if (!body) return;
    const sig = `${module}:${key}`;
    if (body.dataset.eoTabsDecorated === sig) return;
    body.dataset.eoTabsDecorated = sig;
    if (module === "DOC" && key === "view") buildDocViewChecks(body);
    else if (module === "SHEET") {
      if (key === "insert") body.insertBefore(buildChartGallery(), body.firstChild);
      else if (key === "formula") buildSheetFormulaExtras(body);
      else if (key === "data") buildSheetDataExtras(body);
      else if (key === "view") buildSheetViewChecks(body);
    } else if (module === "SLIDE") {
      if (key === "slideshow") buildSlideSlideshowExtras(body);
      else if (key === "view") buildSlideViewChecks(body);
    }
  }

  function runAction(action, btn) {
    if (action === "doc-reading") {
      clickMenu('#menu-bar .md-item[data-studio-menu-cmd="view-reading"]');
      return;
    }
    if (action === "sheet-sort-asc" || action === "sheet-sort-desc") {
      host.__EASYOFFICE_SHEET_CONTROLLER__?.runSheetStructure?.(action === "sheet-sort-asc" ? "sort-quick-asc" : "sort-quick-desc");
      return;
    }
    if (action === "slide-notes") {
      const box = document.querySelector(".slide-notes-box");
      if (box) box.hidden = !box.hidden;
      if (btn) btn.setAttribute("aria-pressed", String(!box?.hidden));
      scheduleSync();
    }
  }

  function syncDocOptions() {
    for (const input of document.querySelectorAll('#eo-ribbon-tab-body input[data-eo-ribbon-setting^="doc-"]')) {
      const key = input.dataset.eoRibbonSetting;
      const editor = document.getElementById("doc-editor");
      let on = false;
      if (key === "doc-ruler") on = rulerShown();
      else if (key === "doc-tab-marks") on = host.__EASYOFFICE_DOC_OPTIONS__?.tabMarks?.() ?? document.documentElement.dataset.eoShowTabMarks === "true";
      else if (key === "doc-para-marks") on = editor?.dataset.showParaMarks === "true";
      else on = editor?.dataset.showCtrlMarks === "true";
      if (input.checked !== on) input.checked = on;
    }
  }

  function syncSheetOptions() {
    for (const input of document.querySelectorAll('#eo-ribbon-tab-body input[data-eo-ribbon-setting^="sheet-"]')) {
      const key = input.dataset.eoRibbonSetting;
      const pane = document.getElementById("pane-sheet");
      const grid = document.getElementById("sheet-grid");
      let on = false;
      if (key === "sheet-gridlines") on = grid?.dataset.gridlines !== "off";
      else if (key === "sheet-headings") on = grid?.dataset.headings !== "off";
      else if (key === "sheet-axis") on = pane?.dataset.axisHighlight !== "off";
      else if (key === "sheet-page-breaks") on = pane?.dataset.pageBreakPreview === "on" || pane?.dataset.pageLayout === "on";
      else if (key === "sheet-zeros") on = host.__EASYOFFICE_OFFICE_OPTIONS__?.sheetShowZeros?.() !== false;
      if (input.checked !== on) input.checked = on;
    }
    const calcSelect = document.getElementById("sheet-ribbon-calc-mode");
    if (calcSelect) {
      const mode = menuChecked('#menu-bar .md-item[data-sheet-act="calc-manual"]') ? "manual"
        : menuChecked('#menu-bar .md-item[data-sheet-act="calc-auto-no-table"]') ? "autoNoTable" : "auto";
      if (calcSelect.value !== mode) {
        calcSelect.value = mode;
        host.__EASYOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(calcSelect);
      }
    }
  }

  function syncSlideOptions() {
    for (const input of document.querySelectorAll('#eo-ribbon-tab-body input[data-eo-ribbon-setting^="slide-"]')) {
      const key = input.dataset.eoRibbonSetting;
      let on = false;
      if (key === "slide-ruler") on = menuChecked('#menu-bar .md-item[data-slide-act="view-ruler"]');
      else if (key === "slide-grid") on = menuChecked('#menu-bar .md-item[data-slide-act="view-grid"]');
      else if (key === "slide-guides") on = menuChecked('#menu-bar .md-item[data-slide-act="view-guides"]');
      else if (key === "slide-smart") on = host.__EASYOFFICE_SLIDE_CANVAS__?.isSnapEnabled?.() !== false;
      else if (key === "slide-skip-back") on = host.__EASYOFFICE_OFFICE_OPTIONS__?.slideSkipTransitionOnBack?.() === true;
      if (input.checked !== on) input.checked = on;
    }
    const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
    const slide = current.module === "SLIDE" ? canvas?.currentSlide?.() : null;
    const duration = document.getElementById("slide-ribbon-transition-duration");
    if (duration && slide) {
      const seconds = Number.isFinite(slide.transitionMs) ? (slide.transitionMs / 1000).toFixed(2) : "2.00";
      if (document.activeElement !== duration && duration.value !== seconds) duration.value = seconds;
      const value = slide.transition || "none";
      for (const tile of document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")) {
        const on = tile.dataset.transition === value;
        if (tile.classList.contains("selected") !== on) tile.classList.toggle("selected", on);
        if (tile.getAttribute("aria-pressed") !== String(on)) tile.setAttribute("aria-pressed", String(on));
      }
    }
    const animDur = document.getElementById("slide-ribbon-anim-duration");
    const animDelay = document.getElementById("slide-ribbon-anim-delay");
    const animStart = document.getElementById("slide-ribbon-anim-start");
    if (slide && (animDur || animDelay || animStart)) {
      const anims = Array.isArray(slide.anims) ? slide.anims : [];
      const last = anims[anims.length - 1];
      const durVal = last ? (last.durationMs / 1000).toFixed(2) : "0.50";
      const delayVal = last ? (last.delayMs / 1000).toFixed(2) : "0.00";
      if (animDur && document.activeElement !== animDur && animDur.value !== durVal) animDur.value = durVal;
      if (animDelay && document.activeElement !== animDelay && animDelay.value !== delayVal) animDelay.value = delayVal;
      if (animStart && last && animStart.value !== (last.start || "onClick")) {
        animStart.value = last.start || "onClick";
        host.__EASYOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(animStart);
      }
    }
    const notesBtn = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target="eo-action:slide-notes"]');
    if (notesBtn) {
      const pressed = String(!document.querySelector(".slide-notes-box")?.hidden);
      if (notesBtn.getAttribute("aria-pressed") !== pressed) notesBtn.setAttribute("aria-pressed", pressed);
    }
    for (const btn of document.querySelectorAll('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target^="eo-action:"]')) {
      const action = btn.dataset.eoRibbonTarget.slice(10);
      if ((action === "sheet-reading" || action === "sheet-present" || action === "sheet-comfort") && !btn.disabled) btn.disabled = true;
    }
  }

  function syncStatusBar() {
    const setPressed = (id, on) => {
      const btn = document.getElementById(id);
      if (btn && btn.getAttribute("aria-pressed") !== String(on)) btn.setAttribute("aria-pressed", String(on));
    };
    setPressed("btn-doc-status-ruler", rulerShown());
    setPressed("btn-doc-status-grid", document.getElementById("btn-toggle-doc-grid")?.getAttribute("aria-pressed") === "true");
    setPressed("btn-slide-status-ruler", menuChecked('#menu-bar .md-item[data-slide-act="view-ruler"]'));
    setPressed("btn-slide-status-grid", menuChecked('#menu-bar .md-item[data-slide-act="view-grid"]'));
  }

  function sync() {
    syncStatusBar();
    const body = document.getElementById("eo-ribbon-tab-body");
    if (!body || body.hidden) return;
    syncDocOptions();
    syncSheetOptions();
    syncSlideOptions();
  }

  function scheduleSync() {
    if (syncScheduled) return;
    syncScheduled = true;
    const run = () => {
      syncScheduled = false;
      sync();
    };
    if (typeof host.queueMicrotask === "function") host.queueMicrotask(run);
    else if (typeof host.Promise === "function") host.Promise.resolve().then(run);
    else host.setTimeout(run, 0);
  }

  // ---- 공통 클립보드 그룹(DOC·SHEET·SLIDE): 큰 붙여넣기 + 오른쪽 두 줄 작은 명령 -------------------
  function syncClipboardButtonLabel(btn) {
    const label = btn?.querySelector?.(".tb-label");
    const text = btn?.getAttribute?.("aria-label");
    if (label && text && label.textContent !== text) label.textContent = text;
  }

  function syncClipboardLabels() {
    for (const clip of document.querySelectorAll(".eo-home-clipboard")) {
      for (const btn of clip.querySelectorAll(".eo-home-clipboard-paste, .eo-home-clipboard-command")) syncClipboardButtonLabel(btn);
    }
  }

  function makeClipboardButton(cmd, label, iconName, shortcut) {
    const btn = el("button", "tb-btn eo-home-clipboard-command");
    btn.type = "button";
    btn.dataset.studioCmd = cmd;
    btn.setAttribute("aria-label", label);
    btn.title = shortcut ? label + " (" + shortcut + ")" : label;
    const icon = el("span", "tb-icon-svg");
    icon.dataset.icon = iconName;
    icon.setAttribute("aria-hidden", "true");
    btn.appendChild(icon);
    btn.appendChild(el("span", "tb-label", label));
    return btn;
  }

  function wireSlideClipboardButton(btn, cmd) {
    if (!btn || btn.dataset.eoClipWired === "1") return;
    btn.dataset.eoClipWired = "1";
    btn.addEventListener("click", () => clickMenu(`.md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="${cmd}"]`));
  }

  function assembleClipboard(group, paste, cut, copy, formatPainters) {
    paste.classList.remove("eo-home-clipboard-command");
    paste.classList.add("eo-home-clipboard-paste");
    for (const btn of [paste, cut, copy, ...formatPainters]) {
      if (!btn) continue;
      if (btn !== paste) btn.classList.add("eo-home-clipboard-command");
      syncClipboardButtonLabel(btn);
    }
    let side = group.querySelector(".eo-home-clipboard-side");
    if (!side) {
      side = el("div", "eo-home-clipboard-side");
      group.appendChild(side);
    }
    const rows = [...side.querySelectorAll(".eo-home-clipboard-row")];
    const row1 = rows[0] || el("div", "eo-home-clipboard-row");
    const row2 = rows[1] || el("div", "eo-home-clipboard-row");
    if (!row1.parentNode) side.appendChild(row1);
    if (!row2.parentNode) side.appendChild(row2);
    for (const extra of rows.slice(2)) extra.remove();
    row1.replaceChildren(cut, copy);
    row2.replaceChildren(...formatPainters.filter(Boolean));
    group.replaceChildren(paste, side);
    host.__EASYOFFICE_ICONS__?.applyIcons?.(document, group);
    return group;
  }

  function ensureClipboard(bar, kind) {
    if (!bar) return null;
    const track = bar.querySelector(".tb-scroll-track") || bar;
    let group = track.querySelector(".eo-home-clipboard");
    if (!group) {
      const existing = [...track.querySelectorAll(":scope > .tb-group")].find((g) =>
        g.querySelector('[data-studio-cmd="clip-cut"]') || g.querySelector("#btn-slide-format-painter"));
      if (existing) {
        existing.classList.add("eo-home-clipboard");
        group = existing;
      } else {
        group = el("div", "tb-group eo-home-clipboard");
        track.insertBefore(group, track.firstChild);
      }
    }
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "클립보드");
    group.title = "클립보드";
    let paste;
    let cut;
    let copy;
    if (kind === "SLIDE") {
      paste = group.querySelector(".eo-home-clipboard-paste") || makeClipboardButton("clip-paste", "붙여넣기", "paste", "Ctrl+V");
      cut = group.querySelector('[data-studio-cmd="clip-cut"]') || makeClipboardButton("clip-cut", "잘라내기", "cut", "Ctrl+X");
      copy = group.querySelector('[data-studio-cmd="clip-copy"]') || makeClipboardButton("clip-copy", "복사", "copy", "Ctrl+C");
      paste.classList.add("tb-paste");
      wireSlideClipboardButton(paste, "clip-paste");
      wireSlideClipboardButton(cut, "clip-cut");
      wireSlideClipboardButton(copy, "clip-copy");
      const painters = [bar.querySelector("#btn-slide-format-painter")].filter(Boolean);
      return assembleClipboard(group, paste, cut, copy, painters);
    }
    paste = group.querySelector(".tb-paste") || group.querySelector('[data-studio-cmd="clip-paste"]');
    cut = group.querySelector('[data-studio-cmd="clip-cut"]');
    copy = group.querySelector('[data-studio-cmd="clip-copy"]');
    if (!paste || !cut || !copy) return group;
    const painters = [bar.querySelector('.tb-btn[data-kinds~="DOC"][data-studio-cmd="format-painter"]')].filter(Boolean);
    const sheetPainter = bar.querySelector('.tb-btn[data-sheet-act="format-painter"]');
    let oldGroup = null;
    if (sheetPainter) {
      if (!sheetPainter.dataset.kinds) sheetPainter.dataset.kinds = "SHEET";
      oldGroup = sheetPainter.parentElement;
      const mod = document.getElementById("app")?.dataset?.module || current.module;
      sheetPainter.hidden = mod !== "SHEET";
      painters.push(sheetPainter);
    }
    assembleClipboard(group, paste, cut, copy, painters);
    if (oldGroup && oldGroup !== group && oldGroup.classList?.contains?.("tb-group") && oldGroup.querySelectorAll("button").length === 0) oldGroup.remove();
    return group;
  }

  function apply(module, tab) {
    current = { module, tab: tab || "home" };
    sync();
  }

  function bindGlobal() {
    if (bound) return;
    bound = true;
    if (rulerShown()) {
      const app = document.getElementById("app");
      if (app) delete app.dataset.docRuler;
    }
    document.addEventListener("click", (ev) => {
      if (ev.target?.closest?.("#eo-ribbon-tab-body")) return;
      scheduleSync();
    });
    document.addEventListener("change", (ev) => {
      if (ev.target?.closest?.("#eo-ribbon-tab-body")) return;
      scheduleSync();
    });
    document.addEventListener("eo-doc-options-change", scheduleSync);
    document.addEventListener("selectionchange", scheduleSync);
    document.getElementById("btn-doc-status-ruler")?.addEventListener("click", () => {
      setRulerShown(!rulerShown());
      scheduleSync();
    });
    document.getElementById("btn-doc-status-grid")?.addEventListener("click", () => {
      document.getElementById("btn-toggle-doc-grid")?.click();
      scheduleSync();
    });
    document.getElementById("btn-slide-status-ruler")?.addEventListener("click", () => {
      clickMenu('#menu-bar .md-item[data-slide-act="view-ruler"]');
      scheduleSync();
    });
    document.getElementById("btn-slide-status-grid")?.addEventListener("click", () => {
      clickMenu('#menu-bar .md-item[data-slide-act="view-grid"]');
      scheduleSync();
    });
  }

  bindGlobal();

  host.__EASYOFFICE_RIBBON_TABS__ = { apply, sync, scheduleSync, decorateTab, runAction, CHART_TYPES, ensureClipboard, syncClipboardLabels };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
