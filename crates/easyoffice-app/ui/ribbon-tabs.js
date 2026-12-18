(function (host) {
  "use strict";

  // 리본 탭 상태형 컨트롤(체크박스·함수 범주·차트 갤러리·모니터·시간 입력)과 상태 동기화.

  const document = host.document;
  if (!document) return;

  const CHART_TYPES = Object.freeze([
    ["column", "세로 막대형", "chart-column"], ["bar", "가로 막대형", "chart-bar"], ["stock", "주식형", "chart-stock"], ["radar", "표면형", "chart-radar"],
    ["radar", "방사형", "chart-radar"], ["line", "꺾은선형", "chart-line"], ["line", "영역형", "chart-area"], ["pie", "원형 또는 도넛형", "chart-pie"], ["scatter", "분산형 또는 거품형", "chart-scatter"],
  ]);
  const RULER_KEY = "easyoffice.doc.rulerShown"; let current = { module: "", tab: "home" };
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
    for (const [type, label, icon] of CHART_TYPES) {
      const tile = el("button", "eo-ribbon-gallery-tile eo-ribbon-chart-tile");
      tile.type = "button";
      tile.dataset.chartType = type;
      tile.title = label;
      tile.setAttribute("aria-label", label);
      tile.appendChild(iconSlot(icon));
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
        const editor = document.getElementById("doc-editor");
        if (editor) editor.dataset.showAnchorMarks = on ? "true" : "false";
        scheduleSync();
      }),
    ];
    const g = makeGroup("보기 표시", checkGrid(checks, true));
    body.insertBefore(g, body.children[1] || null);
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

  // ---- SLIDE 애니메이션 탭(참조 화면 구조): 단독 미리보기·효과 갤러리·동작 막대·타이밍 --------------------
  const SLIDE_ANIM_EFFECTS = Object.freeze([
    ["none", "없음", "anim-fx-none"],
    ["appear", "나타내기", "anim-fx-appear"],
    ["fade", "밝기 변화", "anim-fx-fade"],
    ["fly", "날아오기", "anim-fx-fly"],
    ["float", "올라오기", "anim-fx-float"],
    ["split", "나누기", "anim-fx-split"],
    ["wipe", "닦아내기", "anim-fx-wipe"],
    ["shape", "도형", "anim-fx-shape"],
    ["wheel", "시계 방향", "anim-fx-wheel"],
    ["blinds", "실선 무늬", "anim-fx-blinds"],
    ["swivel", "회전하며", "anim-fx-swivel"],
    ["zoom", "확대/축소", "anim-fx-zoom"],
    ["spin", "회전", "anim-fx-spin", "emphasis"],
    ["checkerboard", "체커보드", "anim-fx-checkerboard"],
    ["wedge", "쐐기", "anim-fx-wedge"],
    ["bounce", "바운스", "anim-fx-bounce"],
  ]);

  function makeAnimButton(label, display, icon, target) {
    const btn = el("button", "eo-ribbon-btn");
    btn.type = "button";
    btn.setAttribute("aria-label", label);
    btn.title = label;
    btn.dataset.eoRibbonTarget = target;
    btn.appendChild(iconSlot(icon));
    btn.appendChild(el("span", "eo-ribbon-btn-label", display));
    btn.addEventListener("click", () => clickMenu(target));
    return btn;
  }
  function buildSlideAnimationTab(body) {
    const preview = el("div", "eo-ribbon-animation-preview");
    preview.appendChild(makeAnimButton("미리보기", "미리보기", "anim-preview", '.md-item[data-slide-act="anim-preview"]'));
    body.appendChild(preview);
    const area = el("div", "eo-ribbon-animation-gallery");
    const strip = el("div", "eo-ribbon-gallery");
    strip.setAttribute("role", "group"); strip.setAttribute("aria-label", "애니메이션 효과");
    const tiles = [];
    for (const [effect, label, icon, cls] of SLIDE_ANIM_EFFECTS) {
      const tile = el("button", "eo-ribbon-gallery-tile");
      tile.type = "button";
      tile.dataset.effect = effect;
      tile.title = label;
      tile.setAttribute("aria-label", label);
      tile.appendChild(iconSlot(icon));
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
        host.__EASYOFFICE_SLIDE_RUN_ACT__?.("anim:" + (cls || "entrance") + ":" + effect);
      });
      tiles.push(tile);
      strip.appendChild(tile);
    }
    area.appendChild(strip);
    const scroll = el("div", "eo-ribbon-gallery-scroll");
    scroll.hidden = true;
    scroll.setAttribute("role", "group"); scroll.setAttribute("aria-label", "애니메이션 효과 스크롤");
    const scrollButton = (className, label) => {
      const btn = el("button", className);
      btn.type = "button";
      btn.setAttribute("aria-label", label);
      btn.title = label;
      return btn;
    };
    const chevron = (className) => {
      const span = el("span", className);
      span.setAttribute("aria-hidden", "true");
      return span;
    };
    const scrollUp = scrollButton("eo-ribbon-gallery-scroll-up", "이전 애니메이션 효과");
    scrollUp.appendChild(chevron("eo-chevron eo-chevron-up"));
    const scrollDown = scrollButton("eo-ribbon-gallery-scroll-down", "다음 애니메이션 효과");
    scrollDown.appendChild(chevron("eo-chevron"));
    const menuBtn = scrollButton("eo-ribbon-gallery-scroll-menu", "애니메이션 효과 목록");
    menuBtn.setAttribute("aria-haspopup", "menu");
    menuBtn.setAttribute("aria-expanded", "false");
    menuBtn.appendChild(iconSlot("list-bullet"));
    const menu = el("div", "menu-dropdown eo-ribbon-gallery-menu");
    menu.hidden = true;
    menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "애니메이션 효과");
    tiles.forEach((tile, index) => {
      const item = el("button", "md-item");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.tabIndex = -1;
      item.dataset.tileIndex = String(index);
      item.appendChild(el("span", "md-label", tile.getAttribute("aria-label")));
      menu.appendChild(item);
    });
    for (const node of [scrollUp, scrollDown, menuBtn]) scroll.appendChild(node);
    area.appendChild(scroll);
    area.appendChild(menu);
    body.appendChild(area);
    let menuOpen = false;
    const outsideMenu = (ev) => {
      if (menu.contains(ev.target) || menuBtn.contains(ev.target)) return;
      closeMenu(false);
    };
    function closeMenu(refocus) {
      if (!menuOpen) return;
      menuOpen = false;
      menu.hidden = true; menuBtn.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", outsideMenu, true);
      if (refocus) menuBtn.focus?.();
    }
    function openMenu() {
      if (menuOpen) return;
      menuOpen = true;
      menu.hidden = false;
      menuBtn.setAttribute("aria-expanded", "true");
      const rect = menuBtn.getBoundingClientRect();
      menu.style.left = Math.round(rect.left) + "px";
      menu.style.top = Math.round(rect.bottom + 2) + "px";
      document.addEventListener("mousedown", outsideMenu, true);
      menu.querySelector(".md-item")?.focus?.();
    }
    menuBtn.addEventListener("click", () => (menuOpen ? closeMenu(true) : openMenu()));
    wireMenuKeys(menu, closeMenu);
    menu.addEventListener("click", (ev) => {
      const item = ev.target?.closest?.(".md-item");
      if (!item) return;
      closeMenu(false);
      tiles[Number(item.dataset.tileIndex)]?.click();
    });
    const scrollStep = (dir) => {
      const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
      const step = Math.max(120, Math.round(strip.clientWidth * 0.7));
      strip.scrollLeft = Math.max(0, Math.min(max, strip.scrollLeft + dir * step));
      syncScroll();
    };
    scrollUp.addEventListener("click", () => scrollStep(-1));
    scrollDown.addEventListener("click", () => scrollStep(1));
    let resizeObserver = null;
    let scrollScheduled = false;
    function syncScroll() {
      if (!strip.isConnected) {
        resizeObserver?.disconnect?.();
        return;
      }
      const overflow = strip.scrollWidth > strip.clientWidth + 1;
      if (scroll.hidden !== !overflow) scroll.hidden = !overflow;
      if (!overflow) {
        closeMenu(false);
        return;
      }
      const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
      scrollUp.disabled = strip.scrollLeft <= 1;
      scrollDown.disabled = strip.scrollLeft >= max - 1;
    }
    const scheduleScroll = () => {
      if (scrollScheduled) return;
      scrollScheduled = true;
      const run = () => { scrollScheduled = false; syncScroll(); };
      if (typeof host.requestAnimationFrame === "function") host.requestAnimationFrame(run);
      else host.setTimeout?.(run, 0);
    };
    strip.addEventListener("scroll", syncScroll);
    if (typeof host.ResizeObserver === "function") {
      resizeObserver = new host.ResizeObserver(scheduleScroll);
      resizeObserver.observe(strip);
    }
    syncScroll();
    scheduleScroll();
    const actions = el("div", "eo-ribbon-animation-actions");
    actions.appendChild(makeAnimButton("효과 옵션", "효과\n옵션", "anim-effect-options", '.md-item[data-slide-act="anim-pane"]'));
    actions.appendChild(makeAnimButton("애니메이션 추가", "애니메이션\n추가", "anim-add", '.md-item[data-slide-act="anim:entrance:fade"]'));
    const windowBtn = makeAnimButton("애니메이션 창", "애니메이션\n창", "anim-window", '.md-item[data-slide-act="anim-pane"]');
    const painter = document.getElementById("btn-slide-anim-painter");
    if (painter) {
      const painterLabel = painter.querySelector(".eo-ribbon-btn-label");
      if (painterLabel) painterLabel.textContent = "애니메이션\n복사";
      actions.appendChild(painter);
    }
    actions.appendChild(windowBtn);
    body.appendChild(actions);
    const timing = el("div", "eo-ribbon-animation-timing eo-ribbon-timing");
    const startWrap = el("span", "eo-ribbon-timing-field");
    startWrap.appendChild(el("span", "eo-ribbon-field-label", "시작"));
    const startSelect = makeSelect("slide-ribbon-anim-start", "애니메이션 시작", [
      ["onClick", "클릭할 때"], ["withPrevious", "이전 효과와 함께"], ["afterPrevious", "이전 효과 다음에"],
    ], (next) => {
      const canvas = host.__EASYOFFICE_SLIDE_CANVAS__;
      canvas?.mutateWithUndo?.(() => {
        const anims = canvas.currentSlide?.()?.anims || [];
        const last = anims[anims.length - 1];
        if (!last) return false;
        last.start = next || "onClick";
        return true;
      });
      if (!canvas?.currentSlide?.()?.anims?.length) {
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "애니메이션을 먼저 추가하세요";
      }
    });
    startSelect.value = "onClick";
    startWrap.appendChild(startSelect);
    timing.appendChild(startWrap);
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
    const delay = makeTime("slide-ribbon-anim-delay", "지연 시간");
    delay.input.value = "0.00";
    timing.appendChild(dur.wrap);
    timing.appendChild(delay.wrap);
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
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "애니메이션을 먼저 추가하세요";
      }
    };
    dur.input.addEventListener("change", applyTime);
    delay.input.addEventListener("change", applyTime);
    body.appendChild(timing);
    enhance(body);
    syncScroll();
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
      if (key === "animation") buildSlideAnimationTab(body);
      else if (key === "slideshow") buildSlideSlideshowExtras(body);
      else if (key === "view") buildSlideViewChecks(body);
    }
  }

  function runAction(action, btn) {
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
      else if (key === "doc-anchor-marks") on = editor?.dataset.showAnchorMarks !== "false";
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
    const viewRuler = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target="eo-action:doc-ruler"]');
    if (viewRuler) {
      const pressed = String(rulerShown());
      if (viewRuler.getAttribute("aria-pressed") !== pressed) viewRuler.setAttribute("aria-pressed", pressed);
    }
  }

  function sync() {
    syncStatusBar();
    const body = document.getElementById("eo-ribbon-tab-body");
    if (!body || body.hidden) {
      host.__EASYOFFICE_DOC_IDENTICAL__?.sync?.(current.module, current.tab);
      return;
    }
    syncDocOptions();
    syncSheetOptions();
    syncSlideOptions();
    host.__EASYOFFICE_DOC_IDENTICAL__?.sync?.(current.module, current.tab);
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
    host.__EASYOFFICE_ICONS__?.applyIcons?.(document, group);
    return group;
  }

  // 붙여넣기 옵션: DOC·SHEET 편집 메뉴에 이미 있는 하위 항목을 화면 아래 팝업으로 펼친다. 메뉴가 없는
  // 명령(SLIDE 붙여넣기, 복사, 서식복사)에는 ▾를 달지 않는다(참조 목록은 보고서에 적는다).
  function pasteOptionItems(module) {
    const kind = module === "SHEET" ? "SHEET" : module === "DOC" ? "DOC" : "";
    if (!kind) return [];
    const root = [...document.querySelectorAll(".studio-menubar .md-sub[data-kinds]")].find((sub) =>
      (sub.dataset.kinds || "").split(/\s+/).includes(kind)
      && sub.querySelector(':scope > .md-sub-panel[aria-label="붙여넣기 옵션"]'));
    const panel = root?.querySelector(':scope > .md-sub-panel[aria-label="붙여넣기 옵션"]');
    if (!panel) return [];
    const sel = kind === "SHEET" ? "[data-sheet-paste]" : ".md-item[data-studio-menu-cmd]";
    return [...panel.querySelectorAll(sel)].filter((item) => !item.hidden);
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
      const screenRect = (node) => host.__EASYOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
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
    try { rulerVisible = host.localStorage?.getItem(RULER_KEY) === "1"; } catch { rulerVisible = false; }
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

  host.__EASYOFFICE_RIBBON_TABS__ = { apply, sync, scheduleSync, decorateTab, runAction, CHART_TYPES, ensureClipboard, syncClipboardLabels };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
