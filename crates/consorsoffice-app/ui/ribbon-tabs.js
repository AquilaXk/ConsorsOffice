(function (host) {
  "use strict";

  // 리본 탭 상태형 컨트롤(체크박스·함수 범주·차트 갤러리·모니터·시간 입력)과 상태 동기화.

  const document = host.document;
  if (!document) return;

  const CHART_TYPES = Object.freeze([
    ["column", "세로 막대형", "chart-column"], ["bar", "가로 막대형", "chart-bar"], ["stock", "주식형", "chart-stock"], ["radar", "표면형", "chart-radar"],
    ["radar", "방사형", "chart-radar"], ["line", "꺾은선형", "chart-line"], ["line", "영역형", "chart-area"], ["pie", "원형 또는 도넛형", "chart-pie"], ["scatter", "분산형 또는 거품형", "chart-scatter"],
  ]);
  const RULER_KEY = "consorsoffice.doc.rulerShown"; let current = { module: "", tab: "home" };
  let rulerVisible = false, bound = false, syncScheduled = false;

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
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, root);
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, root);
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
    return rulerVisible;
  }

  function setRulerShown(shown) {
    rulerVisible = Boolean(shown);
    const app = document.getElementById("app");
    if (app) {
      if (shown) delete app.dataset.docRuler;
      else app.dataset.docRuler = "hidden";
    }
    // 저장소가 막히면 이번 창에서만 유지한다.
    try { host.localStorage?.setItem(RULER_KEY, shown ? "1" : "0"); } catch { /* ignore */ }
    host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__?.syncRuler?.();
  }

  function toggleButton(target, shown) {
    const btn = document.querySelector(target);
    if (!btn) return;
    const pressed = btn.getAttribute("aria-pressed") === "true";
    if (pressed !== shown) btn.click();
  }

  function buildFunctionCategories() {
    const categories = host.__CONSORSOFFICE_SHEET_FN_DIALOG__?.CATEGORIES || [];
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
        host.__CONSORSOFFICE_SHEET_FN_DIALOG__?.open?.(category.id);
      });
      row.appendChild(btn);
    }
    return makeGroup("함수", row, "eo-ribbon-fn-group");
  }

  function buildChartGallery() {
    const strip = el("div", "eo-ribbon-gallery");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "차트 갤러리");
    for (const [type, label, icon] of CHART_TYPES) {
      const tile = el("button", "eo-ribbon-gallery-tile eo-ribbon-chart-tile");
      tile.type = "button";
      tile.dataset.chartType = type;
      tile.title = label;
      tile.setAttribute("aria-label", label);
      tile.appendChild(iconSlot(icon));
      tile.appendChild(el("span", "eo-ribbon-gallery-caption", label));
      tile.addEventListener("click", () => {
        host.__CONSORSOFFICE_SHEET_CONTROLLER__?.openChartDialog?.(null, type);
      });
      strip.appendChild(tile);
    }
    const g = makeGroup("차트", strip, "eo-ribbon-gallery-group");
    return g;
  }

  function buildSheetFormulaExtras(body) {
    const categories = buildFunctionCategories();
    body.insertBefore(categories, body.firstChild);
  }

  function buildDocViewChecks(body) {
    const checks = [
      makeCheck("탭 문자", "doc-tab-marks", (on) => {
        host.__CONSORSOFFICE_DOC_OPTIONS__?.setTabMarks?.(on);
        scheduleSync();
      }),
      makeCheck("공백", "doc-space-marks", (on) => {
        host.__CONSORSOFFICE_DOC_OPTIONS__?.setShowSpaces?.(on);
        scheduleSync();
      }),
      makeCheck("단락 기호", "doc-para-marks", (on) => {
        toggleButton("#btn-toggle-para-marks", on);
        scheduleSync();
      }),
      makeCheck("개체의 기준 위치", "doc-anchor-marks", (on) => {
        host.__CONSORSOFFICE_DOC_OPTIONS__?.setShowAnchors?.(on);
        const editor = document.getElementById("doc-editor");
        if (editor) editor.dataset.showAnchorMarks = on ? "true" : "false";
        scheduleSync();
      }),
    ];
    const g = makeGroup("보기 표시", checkGrid(checks, true));
    const modeGroup = [...body.children].find((node) => node.getAttribute?.("aria-label") === "보기 모드");
    body.insertBefore(g, modeGroup ? modeGroup.nextSibling : (body.children[1] || null));
  }

  function buildSlideSlideshowExtras(body) {
    const showSettings = () => host.__CONSORSOFFICE_SLIDE_SHOW_SETTINGS__;
    const currentDisplay = showSettings()?.get?.() || { monitor: "auto", resolution: "current" };
    const monitor = makeSelect(
      "slide-ribbon-monitor",
      "모니터",
      [["auto", "자동"], ["primary", "주 모니터"], ["secondary", "보조 모니터"]],
      (val) => {
        showSettings()?.set?.({ monitor: val });
        scheduleSync();
      },
    );
    monitor.value = currentDisplay.monitor || "auto";
    const resolution = makeSelect(
      "slide-ribbon-resolution",
      "해상도",
      [["current", "현재 해상도 사용"], ["1920x1080", "1920×1080"], ["1280x720", "1280×720"], ["1024x768", "1024×768"]],
      (val) => {
        showSettings()?.set?.({ resolution: val });
        scheduleSync();
      },
    );
    resolution.value = currentDisplay.resolution || "current";
    const skip = makeCheck("이전 슬라이드 이동 시 효과 생략", "slide-skip-back", (on) => {
      host.__CONSORSOFFICE_OFFICE_OPTIONS__?.setSlideSkipTransitionOnBack?.(on);
      scheduleSync();
    });
    const row = el("div", "eo-ribbon-slideshow-row");
    const selectWrap = el("span", "eo-ribbon-check-footer");
    selectWrap.appendChild(el("span", "eo-ribbon-field-label", "모니터"));
    selectWrap.appendChild(monitor);
    const resWrap = el("span", "eo-ribbon-check-footer");
    resWrap.appendChild(el("span", "eo-ribbon-field-label", "해상도"));
    resWrap.appendChild(resolution);
    row.appendChild(selectWrap);
    row.appendChild(resWrap);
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
        const options = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
        const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
        if (typeof options?.setSlideSnapToGuides === "function") options.setSlideSnapToGuides(on);
        else if (canvas?.isSnapEnabled?.() !== on) canvas?.toggleSnap?.();
        scheduleSync();
      }),
    ];
    const g = makeGroup("보기 표시", checkGrid(checks, true));
    const winGroup = body.querySelector('.eo-ribbon-tab-group[aria-label="창"]');
    if (winGroup?.parentNode) winGroup.parentNode.insertBefore(g, winGroup);
    else body.appendChild(g);
  }

  // ---- SLIDE 애니메이션 탭(참조 화면 구조): 단독 미리보기·효과 갤러리·동작 막대·타이밍 --------------------
  const tabsExtras = host.__CONSORSOFFICE_RIBBON_TABS_EXTRAS__?.({ document, host, el, iconSlot, clickMenu, makeSelect, enhance, wireMenuKeys });
  const SLIDE_ANIM_EFFECTS = tabsExtras?.SLIDE_ANIM_EFFECTS || [];
  const buildSlideAnimationTab = tabsExtras?.buildSlideAnimationTab || (() => {});

  function decorateTab(module, key, body) {
    if (!body) return;
    const sig = `${module}:${key}`;
    if (body.dataset.eoTabsDecorated === sig) return;
    body.dataset.eoTabsDecorated = sig;
    if ((module === "DOC" || module === "PAGES") && key === "view") buildDocViewChecks(body);
    else if (module === "SHEET") {
      if (key === "formula") buildSheetFormulaExtras(body);
    } else if (module === "SLIDE") {
      if (key === "animation") buildSlideAnimationTab(body);
      else if (key === "slideshow") buildSlideSlideshowExtras(body);
      else if (key === "view") buildSlideViewChecks(body);
    }
  }

  function runAction(action, btn) {
    if (action === "pages-format-sidebar" || action === "pages-doc-sidebar") {
      const kind = action === "pages-format-sidebar" ? "format" : "document";
      const toggle = document.querySelector(`[data-pages-sidebar-toggle="${kind}"]`);
      toggle?.click?.();
      scheduleSync();
      return;
    }
    if (action === "doc-reading") {
      clickMenu('#menu-bar .md-item[data-studio-menu-cmd="view-reading"]');
      return;
    }
    if (action === "doc-ruler") {
      setRulerShown(!rulerShown());
      const shown = String(rulerShown());
      if (btn) btn.setAttribute("aria-pressed", shown);
      for (const node of document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")) {
        if (node.dataset.eoRibbonTarget === "eo-action:doc-ruler") node.setAttribute("aria-pressed", shown);
      }
      scheduleSync();
      return;
    }
    if (action === "sheet-sort-asc" || action === "sheet-sort-desc") {
      host.__CONSORSOFFICE_SHEET_CONTROLLER__?.runSheetStructure?.(action === "sheet-sort-asc" ? "sort-quick-asc" : "sort-quick-desc");
      return;
    }
    if (action.startsWith("sheet-chart:")) {
      host.__CONSORSOFFICE_SHEET_CONTROLLER__?.openChartDialog?.(null, action.slice(12));
      return;
    }
    if (action === "sheet-reading" || action === "sheet-present" || action === "sheet-comfort" || action === "sheet-page-order" || action === "fn-category") {
      host.__CONSORSOFFICE_SHEET_IDENTICAL__?.runAction?.(action, btn);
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
      else if (key === "doc-tab-marks") on = host.__CONSORSOFFICE_DOC_OPTIONS__?.tabMarks?.() ?? document.documentElement.dataset.eoShowTabMarks === "true";
      else if (key === "doc-space-marks") on = host.__CONSORSOFFICE_DOC_OPTIONS__?.showSpaces?.() ?? document.documentElement.dataset.eoShowSpaces === "true";
      else if (key === "doc-para-marks") on = editor?.dataset.showParaMarks === "true";
      else if (key === "doc-anchor-marks") on = host.__CONSORSOFFICE_DOC_OPTIONS__?.showAnchors?.() ?? document.documentElement.dataset.eoShowAnchors === "true";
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
      else if (key === "sheet-formula-bar") on = document.getElementById("sheet-formula-bar")?.hidden !== true;
      else if (key === "sheet-headings") on = grid?.dataset.headings !== "off";
      else if (key === "sheet-axis") on = pane?.dataset.axisHighlight !== "off";
      else if (key === "sheet-page-breaks") on = pane?.dataset.pageBreakPreview === "on" || pane?.dataset.pageLayout === "on";
      else if (key === "sheet-zeros") on = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetShowZeros?.() !== false;
      if (input.checked !== on) input.checked = on;
    }
  }

  function syncSlideOptions() {
    for (const input of document.querySelectorAll('#eo-ribbon-tab-body input[data-eo-ribbon-setting^="slide-"]')) {
      const key = input.dataset.eoRibbonSetting;
      let on = false;
      if (key === "slide-ruler") on = menuChecked('#menu-bar .md-item[data-slide-act="view-ruler"]');
      else if (key === "slide-grid") on = menuChecked('#menu-bar .md-item[data-slide-act="view-grid"]');
      else if (key === "slide-guides") on = menuChecked('#menu-bar .md-item[data-slide-act="view-guides"]');
      else if (key === "slide-smart") on = host.__CONSORSOFFICE_SLIDE_CANVAS__?.isSnapEnabled?.() !== false;
      else if (key === "slide-skip-back") on = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.slideSkipTransitionOnBack?.() === true;
      if (input.checked !== on) input.checked = on;
    }
    const display = host.__CONSORSOFFICE_SLIDE_SHOW_SETTINGS__?.get?.();
    if (display) {
      const ribMon = document.getElementById("slide-ribbon-monitor");
      if (ribMon && document.activeElement !== ribMon && ribMon.value !== display.monitor) {
        ribMon.value = display.monitor;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(ribMon);
      }
      const ribRes = document.getElementById("slide-ribbon-resolution");
      if (ribRes && document.activeElement !== ribRes && ribRes.value !== display.resolution) {
        ribRes.value = display.resolution;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(ribRes);
      }
    }
    const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
    const slide = current.module === "SLIDE" ? canvas?.currentSlide?.() : null;
    const duration = document.getElementById("slide-ribbon-transition-duration");
    if (duration && slide) {
      const ms = host.__CONSORSOFFICE_SLIDE_EXT__?.normalizeTransitionMs?.(slide.transitionMs);
      const seconds = ms !== undefined ? (ms / 1000).toFixed(2) : "2.00";
      if (document.activeElement !== duration && duration.value !== seconds) duration.value = seconds;
      const value = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__?.normalizeTransition?.(slide.transition) || "none";
      for (const tile of document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")) {
        const on = tile.dataset.transition === value;
        if (tile.classList.contains("selected") !== on) tile.classList.toggle("selected", on);
        if (tile.getAttribute("aria-pressed") !== String(on)) tile.setAttribute("aria-pressed", String(on));
      }
      const detail = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-transition-action[aria-label="효과 옵션"]');
      if (detail) detail.disabled = value === "none";
      const click = document.getElementById("slide-ribbon-transition-click");
      if (click) {
        const on = slide.noClickAdvance !== true;
        if (click.checked !== on) click.checked = on;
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
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(animStart);
      }
    }
    const notesBtn = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target="eo-action:slide-notes"]');
    if (notesBtn) {
      const pressed = String(!document.querySelector(".slide-notes-box")?.hidden);
      if (notesBtn.getAttribute("aria-pressed") !== pressed) notesBtn.setAttribute("aria-pressed", pressed);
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
    const viewRuler = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target="eo-action:doc-ruler"]');
    if (viewRuler) {
      const pressed = String(rulerShown());
      if (viewRuler.getAttribute("aria-pressed") !== pressed) viewRuler.setAttribute("aria-pressed", pressed);
    }
    for (const item of document.querySelectorAll('.md-item[data-studio-menu-cmd="doc-ruler"]')) {
      item.setAttribute("aria-checked", String(rulerShown()));
    }
  }

  function sync() {
    syncStatusBar();
    const body = document.getElementById("eo-ribbon-tab-body");
    if (!body || body.hidden) {
      host.__CONSORSOFFICE_DOC_IDENTICAL__?.sync?.(current.module, current.tab);
      host.__CONSORSOFFICE_SHEET_IDENTICAL__?.sync?.(current.module, current.tab);
      return;
    }
    syncDocOptions();
    syncSheetOptions();
    syncSlideOptions();
    host.__CONSORSOFFICE_DOC_IDENTICAL__?.sync?.(current.module, current.tab);
    host.__CONSORSOFFICE_SHEET_IDENTICAL__?.sync?.(current.module, current.tab);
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

  function wireMenuKeys(menu, close) {
    menu.addEventListener("keydown", (ev) => {
      const items = [...menu.querySelectorAll(".md-item")];
      const index = items.indexOf(document.activeElement);
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        close(true);
      } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault?.();
        const step = ev.key === "ArrowDown" ? 1 : -1;
        items[(index + step + items.length) % items.length]?.focus?.();
      } else if (ev.key === "Home" || ev.key === "End") {
        ev.preventDefault?.();
        (ev.key === "Home" ? items[0] : items[items.length - 1])?.focus?.();
      }
    });
  }

  // 공통 클립보드 그룹(DOC·SHEET·SLIDE): 큰 붙여넣기 + 오른쪽 두 줄 작은 명령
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
    const pasteNode = paste.closest?.(".eo-home-clipboard-paste-wrap") || paste;
    group.replaceChildren(pasteNode, side);
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, group);
    return group;
  }

  // 붙여넣기 옵션: DOC·SHEET 편집 메뉴에 이미 있는 하위 항목을 화면 아래 팝업으로 펼친다. 메뉴가 없는
  // 명령(SLIDE 붙여넣기, 복사, 서식복사)에는 chevron 캐럿을 달지 않는다(참조 목록은 보고서에 적는다).
  function pasteOptionItems(module) {
    const isPages = module === "PAGES" || (module === "DOC" && document.getElementById("app")?.dataset?.docFlavor === "pages");
    const kind = module === "SHEET" ? "SHEET" : (module === "DOC" || isPages) ? "DOC" : "";
    if (!kind) return [];
    const root = [...document.querySelectorAll(".studio-menubar .md-sub[data-kinds]")].find((sub) =>
      (sub.dataset.kinds || "").split(/\s+/).includes(kind)
      && sub.querySelector(':scope > .md-sub-panel[aria-label="붙여넣기 옵션"]'));
    const panel = root?.querySelector(':scope > .md-sub-panel[aria-label="붙여넣기 옵션"]');
    if (!panel) return [];
    const sel = kind === "SHEET" ? "[data-sheet-paste]" : ".md-item[data-studio-menu-cmd]";
    return [...panel.querySelectorAll(sel)].filter((item) => isPages || !item.hidden);
  }

  function ensurePasteMenu(paste) {
    if (!paste || paste.dataset.eoPasteMenu === "1") return paste;
    paste.dataset.eoPasteMenu = "1";
    const wrap = el("span", "eo-home-clipboard-paste-wrap tb-split");
    paste.parentNode.insertBefore(wrap, paste);
    wrap.appendChild(paste);
    const arrow = el("button", "eo-home-clipboard-arrow");
    arrow.type = "button";
    arrow.setAttribute("aria-label", "붙여넣기 옵션");
    arrow.title = "붙여넣기 옵션";
    arrow.setAttribute("aria-haspopup", "menu");
    arrow.setAttribute("aria-expanded", "false");
    const chevron = el("span", "eo-chevron");
    chevron.setAttribute("aria-hidden", "true");
    arrow.appendChild(chevron);
    const menu = el("div", "menu-dropdown eo-ribbon-clipboard-menu");
    menu.hidden = true;
    menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "붙여넣기 옵션");
    wrap.appendChild(arrow);
    wrap.appendChild(menu);
    let open = false;
    const outside = (ev) => {
      if (wrap.contains(ev.target)) return;
      closeMenu(false);
    };
    function closeMenu(refocus) {
      if (!open) return;
      open = false;
      try { menu.hidePopover?.(); } catch { /* hidden already */ }
      if (menu.hasAttribute("popover")) menu.removeAttribute("popover");
      menu.hidden = true;
      arrow.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", outside, true);
      if (refocus) arrow.focus?.();
    }
    function fillMenu() {
      const module = document.getElementById("app")?.dataset?.module || current.module || "DOC";
      const items = pasteOptionItems(module);
      menu.replaceChildren(...items.map((original) => {
        const item = el("button", "md-item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.tabIndex = -1;
        const label = original.querySelector?.(".md-label")?.textContent?.trim() || original.textContent.trim();
        item.appendChild(el("span", "md-label", label));
        item.addEventListener("click", (ev) => {
          ev.preventDefault?.();
          closeMenu(false);
          if (!original.disabled && original.getAttribute("aria-disabled") !== "true") original.click();
          paste.focus?.();
        });
        return item;
      }));
      return items.length;
    }
    function openMenu() {
      if (open) return;
      if (!fillMenu()) return;
      open = true;
      menu.hidden = false;
      arrow.setAttribute("aria-expanded", "true");
      const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
      const rect = screenRect(arrow);
      if (rect && rect.width > 0) {
        menu.style.left = Math.round(rect.left) + "px";
        menu.style.top = Math.round(rect.bottom + 2) + "px";
      }
      if (typeof menu.showPopover === "function") {
        menu.setAttribute("popover", "manual");
        try { menu.showPopover(); } catch { /* fixed box fallback */ }
      }
      document.addEventListener("mousedown", outside, true);
      menu.querySelector(".md-item")?.focus?.();
    }
    arrow.addEventListener("click", () => (open ? closeMenu(true) : openMenu()));
    arrow.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" || ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault?.();
        openMenu();
      } else if (ev.key === "Escape" && open) {
        ev.preventDefault?.();
        closeMenu(true);
      }
    });
    wireMenuKeys(menu, closeMenu);
    return paste;
  }

  function ensureSplitDropdown(btn, opts) {
    if (!btn || btn.dataset.eoSplitMenu === "1") return;
    btn.dataset.eoSplitMenu = "1";
    const wrap = el("span", opts.wrapClass);
    btn.parentNode.insertBefore(wrap, btn);
    wrap.appendChild(btn);
    const arrow = el("button", opts.arrowClass);
    arrow.type = "button";
    arrow.setAttribute("aria-label", opts.arrowLabel);
    arrow.title = opts.arrowLabel;
    arrow.setAttribute("aria-haspopup", "menu");
    arrow.setAttribute("aria-expanded", "false");
    const chevron = el("span", "eo-chevron");
    chevron.setAttribute("aria-hidden", "true");
    arrow.appendChild(chevron);
    const menu = el("div", "menu-dropdown eo-ribbon-clipboard-menu eo-home-split-menu");
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", opts.menuLabel);
    wrap.appendChild(arrow);
    wrap.appendChild(menu);
    let open = false;
    const outside = (ev) => { if (!wrap.contains(ev.target)) closeMenu(false); };
    function closeMenu(refocus) {
      if (!open) return;
      open = false;
      try { menu.hidePopover?.(); } catch { /* hidden already */ }
      if (menu.hasAttribute("popover")) menu.removeAttribute("popover");
      menu.hidden = true;
      arrow.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", outside, true);
      if (refocus) arrow.focus?.();
    }
    function openMenu() {
      if (open) return;
      const items = opts.items();
      if (!items.length) return;
      menu.replaceChildren(...items.map((entry) => {
        const item = el("button", "md-item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.tabIndex = -1;
        item.appendChild(el("span", "md-label", entry.label));
        item.addEventListener("click", (ev) => {
          ev.preventDefault?.();
          closeMenu(false);
          entry.run?.();
          btn.focus?.();
        });
        return item;
      }));
      open = true;
      menu.hidden = false;
      arrow.setAttribute("aria-expanded", "true");
      const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
      const rect = screenRect(arrow);
      if (rect && rect.width > 0) {
        menu.style.left = Math.round(rect.left) + "px";
        menu.style.top = Math.round(rect.bottom + 2) + "px";
      }
      if (typeof menu.showPopover === "function") {
        menu.setAttribute("popover", "manual");
        try { menu.showPopover(); } catch { /* fixed box fallback */ }
      }
      document.addEventListener("mousedown", outside, true);
      menu.querySelector(".md-item")?.focus?.();
    }
    arrow.addEventListener("click", () => (open ? closeMenu(true) : openMenu()));
    arrow.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" || ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault?.();
        openMenu();
      } else if (ev.key === "Escape" && open) {
        ev.preventDefault?.();
        closeMenu(true);
      }
    });
    wireMenuKeys(menu, closeMenu);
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
      const painter = bar.querySelector("#btn-slide-format-painter");
      const painters = [painter].filter(Boolean);
      assembleClipboard(group, paste, cut, copy, painters);
      const clipApi = () => host.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
      ensureSplitDropdown(paste, {
        wrapClass: "eo-home-clipboard-paste-wrap tb-split",
        arrowClass: "eo-home-clipboard-arrow",
        arrowLabel: "붙여넣기 옵션",
        menuLabel: "붙여넣기 옵션",
        items: () => [
          { label: "원본 서식 유지", run: () => clipApi()?.pasteClipboard?.() },
          { label: "텍스트만 유지", run: () => clipApi()?.pasteTextOnly?.() },
        ],
      });
      ensureSplitDropdown(copy, {
        wrapClass: "tb-split eo-home-split-wrap",
        arrowClass: "eo-home-split-arrow",
        arrowLabel: "복사 옵션",
        menuLabel: "복사 옵션",
        items: () => [
          { label: "복사", run: () => clipApi()?.copySelected?.() },
          { label: "잘라내기", run: () => clipApi()?.cutSelected?.() },
        ],
      });
      ensureSplitDropdown(painter, {
        wrapClass: "tb-split eo-home-split-wrap",
        arrowClass: "eo-home-split-arrow",
        arrowLabel: "서식복사 옵션",
        menuLabel: "서식복사 옵션",
        items: () => [
          { label: "서식복사", run: () => painter?.click?.() },
          { label: "서식 붙여넣기", run: () => clickMenu('.md-item[data-kinds="SLIDE"][data-slide-act="format-paste"]') },
          { label: "모든 서식 지우기", run: () => clickMenu('.md-item[data-kinds="SLIDE"][data-slide-act="format-clear"]') },
        ],
      });
      return group;
    }
    paste = group.querySelector(".tb-paste") || group.querySelector('[data-studio-cmd="clip-paste"]');
    cut = group.querySelector('[data-studio-cmd="clip-cut"]');
    copy = group.querySelector('[data-studio-cmd="clip-copy"]');
    if (!paste || !cut || !copy) return group;
    ensurePasteMenu(paste);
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
    try {
      const storage = host.localStorage;
      const val = storage?.getItem(RULER_KEY);
      rulerVisible = val === "1";
    } catch { rulerVisible = false; }
    const app = document.getElementById("app");
    if (app) {
      if (rulerVisible) delete app.dataset.docRuler;
      else app.dataset.docRuler = "hidden";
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
    document.addEventListener("eo-doc-mutated", scheduleSync);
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

  host.__CONSORSOFFICE_RIBBON_TABS__ = { apply, sync, scheduleSync, decorateTab, runAction, CHART_TYPES, ensureClipboard, syncClipboardLabels };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
