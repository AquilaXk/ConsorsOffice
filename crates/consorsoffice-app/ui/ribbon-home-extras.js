// 홈 리본 보조 빌더: 크기 콤보 목록과 SLIDE 디자인·화면 전환 리본 갤러리.
// ribbon-home.js의 공통 DOM·아이콘 헬퍼를 인자로 받아 같은 동작을 유지한다.
(function (host) {
  "use strict";

  host.__CONSORSOFFICE_RIBBON_HOME_EXTRAS__ = function (u) {
    const { SIZE_LIST, document, el, byId, fire, trackOf, iconSlot, clickMenu, enhance, groupEl, makeInsetButton, addCaret, fillSelect } = u;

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
        const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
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

    // ---- C06·C28 탭 껍데기: 테마·화면 전환 리본 갤러리 ----------------------------------------------
    function galleryGroup(className, label) {
      const g = groupEl(className, label);
      g.classList.add("eo-ribbon-gallery-group");
      return g;
    }

    function buildThemeGallery() {
      const themes = host.__CONSORSOFFICE_SLIDE_THEMES__?.THEMES || [];
      const thmx = host.__CONSORSOFFICE_THMX_UI__;
      const g = galleryGroup("eo-ribbon-theme-gallery", "테마");
      const strip = el("div", "eo-theme-strip");
      const viewport = el("div", "eo-theme-strip-viewport");
      viewport.id = "eo-theme-strip-viewport";
      viewport.setAttribute("role", "group"); viewport.setAttribute("aria-label", "테마 갤러리");
      const grid = el("div", "eo-theme-strip-grid");
      viewport.appendChild(grid);
      const controls = el("div", "eo-theme-strip-controls");
      const scrollButton = (className, label) => {
        const btn = el("button", "eo-theme-strip-btn " + className);
        btn.type = "button";
        btn.setAttribute("aria-label", label);
        btn.title = label;
        return btn;
      };
      const chevron = (up) => el("span", "eo-chevron" + (up ? " eo-chevron-up" : ""));
      const up = scrollButton("eo-theme-strip-up", "테마 위로"); up.appendChild(chevron(true));
      const down = scrollButton("eo-theme-strip-down", "테마 아래로"); down.appendChild(chevron(false));
      const more = scrollButton("eo-theme-strip-more", "테마 펼치기");
      more.setAttribute("aria-haspopup", "dialog");
      more.setAttribute("aria-expanded", "false");
      const glyph = el("span", "eo-theme-strip-more-glyph");
      glyph.appendChild(el("span", "eo-theme-strip-more-bar"));
      glyph.appendChild(chevron(false));
      more.appendChild(glyph);
      controls.appendChild(up);
      controls.appendChild(down);
      controls.appendChild(more);
      strip.appendChild(viewport);
      strip.appendChild(controls);
      const currentName = () => host.__CONSORSOFFICE_SLIDE_CANVAS__?.currentSlide?.()?.colorScheme?.name || "";
      const currentEntry = () => {
        const name = currentName();
        return { name, theme: themes.find((t) => t.name === name) || themes.find((t) => t.id === "consorsoffice") || themes[0] };
      };
      const mark = () => {
        const name = currentName();
        for (const tile of grid.children) {
          const on = tile.dataset.themeName === name;
          tile.classList.toggle("selected", on);
          tile.setAttribute("aria-pressed", String(on));
        }
      };
      if (thmx?.renderThemeTiles) {
        thmx.renderThemeTiles(document, grid, themes, currentEntry().theme?.id || "", (tile) => {
          const theme = themes.find((t) => t.id === tile.id);
          if (!theme) return;
          void Promise.resolve(host.__CONSORSOFFICE_SLIDE_THEMES_UI__?.applyThemeWithUndo?.(theme, { applyBackground: true })).then(mark);
        }, { tileClass: "eo-ribbon-theme-tile" });
      }
      const syncScroll = () => {
        const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        up.disabled = viewport.scrollTop <= 0.5;
        down.disabled = viewport.scrollTop >= max - 0.5;
      };
      up.addEventListener("click", () => { viewport.scrollTop = 0; syncScroll(); });
      down.addEventListener("click", () => { viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight); syncScroll(); });
      viewport.addEventListener("scroll", syncScroll);
      more.addEventListener("click", () => {
        if (thmx?.themePopupOpen?.()) {
          thmx.closeThemePopup?.(false);
          more.setAttribute("aria-expanded", "false");
          return;
        }
        const rect = viewport.getBoundingClientRect();
        thmx?.openThemePopup?.({
          document,
          module: "SLIDE",
          title: currentEntry().name || currentEntry().theme?.name || "",
          tiles: themes,
          selectedId: currentEntry().theme?.id || "",
          anchorRect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
          ignore: more,
          anchorEl: more,
          onPick: (tile) => {
            const theme = themes.find((t) => t.id === tile.id);
            if (!theme) return;
            void Promise.resolve(host.__CONSORSOFFICE_SLIDE_THEMES_UI__?.applyThemeWithUndo?.(theme, { applyBackground: true })).then(mark);
          },
          onOptions: () => host.__CONSORSOFFICE_SLIDE_THEMES_UI__?.openOptions?.(),
        });
        more.setAttribute("aria-expanded", "true");
      });
      g.appendChild(strip);
      host.__CONSORSOFFICE_SLIDE_THEME_GALLERY_REFRESH__ = mark;
      enhance(strip);
      mark();
      const refreshScroll = () => syncScroll();
      if (typeof host.requestAnimationFrame === "function") host.requestAnimationFrame(refreshScroll);
      else host.setTimeout?.(refreshScroll, 0);
      if (typeof host.ResizeObserver === "function") new host.ResizeObserver(refreshScroll).observe(viewport);
      syncScroll();
      return g;
    }

    // DOC 디자인 탭의 문서 서식 인라인 갤러리 (PD-453 + PD-1119 실캡처 1:1):
    // 왼쪽 테마 단추 + 12종 문서 서식 갤러리 + 오른쪽 색·글꼴·단락 간격·효과·기본값으로 설정·문서 서식….
    function buildDocThemeGallery() {
      const design = host.__CONSORSOFFICE_DOC_DESIGN__;
      const themes = design?.THEMES || [];
      const schemes = design?.COLOR_SCHEMES || [];
      const g = galleryGroup("eo-ribbon-doc-theme-gallery", "문서 서식");
      const envNow = () => ({ document, editor: byId("doc-editor"), runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ });

      const makeDesignBtn = (cls, label, icon, onClick) => {
        const btn = el("button", "eo-ribbon-text-btn " + cls);
        btn.type = "button";
        btn.setAttribute("aria-label", label);
        btn.title = label;
        btn.appendChild(iconSlot(icon));
        btn.appendChild(el("span", "eo-ribbon-gallery-caption", label));
        btn.addEventListener("click", (ev) => onClick(btn, ev));
        return btn;
      };

      let openPicker = null;
      const closePicker = () => {
        if (!openPicker) return;
        const { menu, trigger, onOutside } = openPicker;
        menu.remove();
        trigger?.setAttribute?.("aria-expanded", "false");
        document.removeEventListener("mousedown", onOutside, true);
        openPicker = null;
      };
      const showPicker = (trigger, label, items, onPick) => {
        if (openPicker && openPicker.trigger === trigger) {
          closePicker();
          return;
        }
        closePicker();
        const menu = el("div", "menu-dropdown eo-doc-design-picker");
        menu.setAttribute("role", "menu");
        menu.setAttribute("aria-label", label);
        for (const item of items) {
          const row = el("button", "md-item");
          row.type = "button";
          row.setAttribute("role", "menuitem");
          if (Array.isArray(item.colors)) {
            const chips = el("span", "eo-doc-theme-swatches");
            chips.setAttribute("aria-hidden", "true");
            for (const idx of [4, 5, 6, 7]) {
              const chip = el("span", "eo-doc-theme-swatch");
              chip.style.backgroundColor = "#" + (item.colors[idx] || "4472C4");
              chips.appendChild(chip);
            }
            row.appendChild(chips);
          }
          row.appendChild(el("span", "md-label", item.name));
          row.addEventListener("click", () => {
            closePicker();
            onPick(item);
          });
          menu.appendChild(row);
        }
        document.body.appendChild(menu);
        const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
        const rect = screenRect(trigger);
        menu.style.position = "fixed";
        menu.style.left = Math.max(4, Math.round(rect?.left || 0)) + "px";
        menu.style.top = Math.round((rect?.bottom || 0) + 2) + "px";
        menu.style.zIndex = "12000";
        trigger.setAttribute("aria-expanded", "true");
        const onOutside = (ev) => {
          if (!menu.contains(ev.target) && !trigger.contains(ev.target)) closePicker();
        };
        document.addEventListener("mousedown", onOutside, true);
        openPicker = { menu, trigger, onOutside };
      };

      const themeBtn = makeDesignBtn("eo-ribbon-doc-theme-btn", "테마", "doc-themes", () => {
        closePicker();
        design?.openTheme?.(envNow());
      });
      const strip = el("div", "eo-ribbon-gallery");
      strip.setAttribute("role", "group");
      strip.setAttribute("aria-label", "문서 서식 갤러리");
      const stored = () => {
        try {
          const meta = host.__CONSORSOFFICE_SAVE_DOC_META__?.readWordMeta?.(byId("doc-editor")?.dataset?.eoWordMeta)?.docTheme;
          if (meta?.name) return meta.name;
        } catch { /* no document metadata yet */ }
        return "";
      };
      const mark = () => {
        const current = stored();
        for (const tile of strip.querySelectorAll(".eo-doc-theme-tile")) {
          const on = tile.dataset.docThemeName === current;
          tile.classList.toggle("selected", on);
          tile.setAttribute("aria-pressed", String(on));
        }
      };
      for (const theme of themes) {
        const colors = byIdInScheme(schemes, theme.colorId)?.colors || null;
        const tile = el("button", "eo-ribbon-gallery-tile eo-doc-theme-tile");
        tile.type = "button";
        tile.dataset.docTheme = theme.id;
        tile.dataset.docThemeName = theme.name;
        tile.title = theme.name;
        tile.setAttribute("aria-label", theme.name);
        tile.setAttribute("aria-pressed", "false");
        const swatches = el("span", "eo-doc-theme-swatches");
        swatches.setAttribute("aria-hidden", "true");
        for (const idx of [0, 1, 4, 5]) {
          const chip = el("span", "eo-doc-theme-swatch");
          chip.style.backgroundColor = "#" + (colors?.[idx] || ["000000", "FFFFFF", "4472C4", "ED7D31"][idx === 0 ? 0 : idx === 1 ? 1 : idx === 4 ? 2 : 3]);
          swatches.appendChild(chip);
        }
        tile.appendChild(swatches);
        tile.appendChild(el("span", "eo-ribbon-gallery-caption", theme.name));
        const previewTheme = () => {
          if (host.__CONSORSOFFICE_DOC_OPTIONS__?.livePreview?.() === false) return;
          design?.previewPreset?.(theme.id);
        };
        tile.addEventListener("mouseenter", previewTheme);
        tile.addEventListener("mouseleave", () => design?.endPreview?.());
        tile.addEventListener("blur", () => design?.endPreview?.());
        tile.addEventListener("click", () => {
          design?.endPreview?.();
          if (design?.applyPreset?.(theme.id)) mark();
        });
        strip.appendChild(tile);
      }

      const colorsBtn = makeDesignBtn("eo-ribbon-doc-colors-btn", "색", "doc-colors", (btn) => {
        showPicker(btn, "색", schemes, (item) => { if (design?.applyPartial?.("colors", item.id, envNow())) mark(); });
      });
      const fontsBtn = makeDesignBtn("eo-ribbon-doc-fonts-btn", "글꼴", "doc-fonts", (btn) => {
        showPicker(btn, "글꼴", design?.FONT_SCHEMES || [], (item) => { if (design?.applyPartial?.("fonts", item.id, envNow())) mark(); });
      });
      const spacingBtn = makeDesignBtn("eo-ribbon-doc-spacing-btn", "단락 간격", "doc-para-spacing", (btn) => {
        showPicker(btn, "단락 간격", design?.PARA_SPACINGS || [], (item) => { if (design?.applyPartial?.("spacing", item.id, envNow())) mark(); });
      });
      const effectsBtn = makeDesignBtn("eo-ribbon-doc-effects-btn", "효과", "doc-effects", (btn) => {
        showPicker(btn, "효과", design?.EFFECTS || [], (item) => { if (design?.applyPartial?.("effect", item.id, envNow())) mark(); });
      });
      const defaultBtn = makeDesignBtn("eo-ribbon-doc-default-btn", "기본값으로 설정", "doc-set-default", () => {
        closePicker();
        design?.saveCurrentAsDefault?.(envNow());
      });
      const more = makeDesignBtn("eo-ribbon-doc-design-more", "문서 서식…", "doc-themes", () => {
        closePicker();
        design?.openDesignDialog?.(envNow());
      });

      const quickStack = el("div", "eo-doc-design-stack");
      quickStack.appendChild(spacingBtn);
      quickStack.appendChild(effectsBtn);
      quickStack.appendChild(defaultBtn);
      const side = el("div", "eo-ribbon-gallery-side eo-doc-design-side");
      side.appendChild(colorsBtn);
      side.appendChild(fontsBtn);
      side.appendChild(quickStack);
      side.appendChild(more);
      g.appendChild(themeBtn);
      g.appendChild(strip);
      g.appendChild(side);
      enhance(g);
      mark();
      return g;
    }

    function byIdInScheme(schemes, id) {
      return schemes.find((s) => s.id === id) || schemes[0] || null;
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
      const TRANSITION_ICONS = {
        none: "transition-none", dissolve: "transition-cut", fade: "transition-fade", push: "transition-push",
        wipe: "transition-wipe", split: "transition-split", zoom: "transition-uncover", blinds: "transition-stripes",
        shape: "transition-shape", pull: "transition-pull", cover: "transition-cover", newsflash: "transition-blink",
        flip: "transition-fall", gallery: "transition-drape", doors: "transition-curtain",
        randomBar: "transition-stripes", checker: "transition-stripes", comb: "transition-stripes",
        clock: "transition-shape", wedge: "transition-shape", cube: "transition-fall", rotate: "transition-fall",
        window: "transition-curtain", vortex: "transition-shape", ripple: "transition-shape",
        honeycomb: "transition-shape", flash: "transition-blink",
        cut: "transition-cut", random: "transition-fade", reveal: "transition-fade", switch: "transition-fall",
        ferris: "transition-drape", conveyor: "transition-push", pan: "transition-push", orbit: "transition-fall",
        glitter: "transition-blink", shred: "transition-stripes", flythrough: "transition-uncover",
        warp: "transition-uncover", wheelReverse: "transition-shape", fallOver: "transition-fall",
        drape: "transition-drape", curtains: "transition-curtain", wind: "transition-wipe",
        prestige: "transition-fade", fracture: "transition-split", crush: "transition-cover",
        peelOff: "transition-pull", pageCurl: "transition-pull", airplane: "transition-push",
        origami: "transition-drape", morph: "transition-fade",
      };
      function mark() {
        const value = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__?.normalizeTransition?.(select?.value) || "none";
        for (const tile of tiles) {
          const on = tile.dataset.transition === value;
          tile.classList.toggle("selected", on);
          tile.setAttribute("aria-pressed", String(on));
        }
        if (detail) detail.disabled = value === "none";
      }
      for (const opt of options) {
        const tile = el("button", "eo-ribbon-gallery-tile");
        tile.type = "button";
        tile.dataset.transition = opt.value;
        tile.title = opt.textContent.trim();
        tile.setAttribute("aria-label", opt.textContent.trim());
        tile.setAttribute("aria-pressed", "false");
        tile.appendChild(iconSlot(TRANSITION_ICONS[opt.value] || "transition-none"));
        tile.appendChild(el("span", "eo-ribbon-gallery-caption", opt.textContent.trim()));
        tile.addEventListener("click", () => {
          if (!select) return;
          select.value = opt.value;
          fire(select, "change");
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
          mark();
        });
        tiles.push(tile);
        strip.appendChild(tile);
      }
      select?.addEventListener("change", mark);
      const timing = el("div", "eo-ribbon-timing");
      const input = el("input", "eo-ribbon-time-input");
      input.type = "number";
      input.setAttribute("type", "number");
      input.id = "slide-ribbon-transition-duration";
      input.min = "0";
      input.max = "60";
      input.step = "0.25";
      input.setAttribute("min", "0");
      input.setAttribute("max", "60");
      input.setAttribute("step", "0.25");
      input.setAttribute("aria-label", "전환 지속 시간 (초)");
      input.value = "2.00";
      input.addEventListener("change", () => {
        const seconds = Math.max(0, Math.min(60, Number(input.value) || 0));
        input.value = seconds.toFixed(2);
        const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
        canvas?.mutateWithUndo?.(() => {
          const slide = canvas.currentSlide?.();
          if (!slide) return false;
          slide.transitionMs = Math.round(seconds * 1000);
          return true;
        });
      });
      const unit = el("span", "dialog-unit", "초");
      timing.appendChild(input);
      timing.appendChild(unit);
      host.__CONSORSOFFICE_NUMBER_STEPPER__?.enhanceNumberField?.(document, input);
      const clickLabel = el("label", "eo-ribbon-check");
      const clickInput = el("input");
      clickInput.type = "checkbox";
      clickInput.id = "slide-ribbon-transition-click";
      clickInput.checked = true;
      clickLabel.appendChild(clickInput);
      clickLabel.appendChild(el("span", "", "마우스를 클릭할 때"));
      clickInput.addEventListener("change", () => {
        const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
        const slide = canvas?.currentSlide?.();
        if (!slide) return;
        canvas.mutateWithUndo?.(() => { slide.noClickAdvance = clickInput.checked ? undefined : true; return true; });
      });
      const makeAction = (label, icon) => {
        const btn = el("button", "eo-ribbon-text-btn eo-ribbon-transition-action");
        btn.type = "button";
        btn.setAttribute("aria-label", label);
        btn.title = label;
        btn.appendChild(iconSlot(icon));
        btn.appendChild(el("span", "eo-ribbon-gallery-caption", label));
        return btn;
      };
      const detail = makeAction("효과 옵션", "anim-effect-options");
      detail.disabled = true;
      detail.addEventListener("click", () => clickMenu('.md-item[data-kinds="SLIDE"][data-slide-act="transition-dialog"]'));
      const applyAll = makeAction("모두 적용", "slide-duplicate");
      applyAll.addEventListener("click", () => {
        const effect = select?.value || "none";
        const seconds = Math.max(0, Math.min(60, Number(input.value) || 0));
        host.__CONSORSOFFICE_SLIDE_TRANSITION_API__?.applyAll?.(effect, Math.round(seconds * 1000));
      });
      const actions = el("div", "eo-ribbon-gallery-actions eo-ribbon-transition-actions");
      actions.appendChild(detail);
      actions.appendChild(applyAll);
      const timingStack = el("div", "eo-ribbon-transition-timing");
      timingStack.appendChild(timing);
      timingStack.appendChild(clickLabel);
      const side = el("div", "eo-ribbon-gallery-side eo-ribbon-transition-side");
      side.appendChild(actions);
      side.appendChild(timingStack);
      const stripWrap = el("div", "eo-ribbon-transition-strip");
      stripWrap.appendChild(strip);
      const scroll = el("div", "eo-ribbon-gallery-scroll");
      scroll.hidden = true;
      scroll.setAttribute("role", "group"); scroll.setAttribute("aria-label", "화면 전환 효과 스크롤");
      const scrollBtn = (cls, label) => {
        const b = el("button", cls);
        b.type = "button";
        b.setAttribute("aria-label", label);
        b.title = label;
        return b;
      };
      const chev = (cls) => {
        const s = el("span", cls);
        s.setAttribute("aria-hidden", "true");
        return s;
      };
      const scrollUp = scrollBtn("eo-ribbon-gallery-scroll-up", "이전 전환 효과");
      scrollUp.appendChild(chev("eo-chevron eo-chevron-up"));
      const scrollDown = scrollBtn("eo-ribbon-gallery-scroll-down", "다음 전환 효과");
      scrollDown.appendChild(chev("eo-chevron"));
      const menuBtn = scrollBtn("eo-ribbon-gallery-scroll-menu", "전환 효과 목록");
      menuBtn.setAttribute("aria-haspopup", "menu");
      menuBtn.setAttribute("aria-expanded", "false");
      menuBtn.appendChild(iconSlot("list-bullet"));
      const menu = el("div", "menu-dropdown eo-ribbon-gallery-menu");
      menu.hidden = true;
      menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "화면 전환 효과");
      tiles.forEach((tile, index) => {
        const item = el("button", "md-item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.tabIndex = -1;
        item.dataset.tileIndex = String(index);
        item.appendChild(el("span", "md-label", tile.getAttribute("aria-label")));
        menu.appendChild(item);
      });
      for (const n of [scrollUp, scrollDown, menuBtn]) scroll.appendChild(n);
      stripWrap.appendChild(scroll);
      stripWrap.appendChild(menu);
      let menuOpen = false;
      const outsideMenu = (ev) => {
        if (!menu.contains(ev.target) && !menuBtn.contains(ev.target)) closeMenu(false);
      };
      const closeMenu = (refocus) => {
        if (!menuOpen) return;
        menuOpen = false;
        menu.hidden = true; menuBtn.setAttribute("aria-expanded", "false");
        document.removeEventListener("mousedown", outsideMenu, true);
        if (refocus) menuBtn.focus?.();
      };
      const openMenu = () => {
        if (menuOpen) return;
        menuOpen = true;
        menu.hidden = false; menuBtn.setAttribute("aria-expanded", "true");
        const r = menuBtn.getBoundingClientRect();
        menu.style.left = Math.round(r.left) + "px";
        menu.style.top = Math.round(r.bottom + 2) + "px";
        document.addEventListener("mousedown", outsideMenu, true);
        menu.querySelector(".md-item")?.focus?.();
      };
      menuBtn.addEventListener("click", () => (menuOpen ? closeMenu(true) : openMenu()));
      menu.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") { ev.preventDefault?.(); closeMenu(true); }
      });
      menu.addEventListener("click", (ev) => {
        const item = ev.target?.closest?.(".md-item");
        if (!item) return;
        closeMenu(false);
        tiles[Number(item.dataset.tileIndex)]?.click();
      });
      const syncScroll = () => {
        if (!strip.isConnected) return;
        const overflow = strip.scrollWidth > strip.clientWidth + 1;
        scroll.hidden = !overflow;
        if (!overflow) { closeMenu(false); return; }
        const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
        scrollUp.disabled = strip.scrollLeft <= 1;
        scrollDown.disabled = strip.scrollLeft >= max - 1;
      };
      const scrollStep = (dir) => {
        const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
        strip.scrollLeft = Math.max(0, Math.min(max, strip.scrollLeft + dir * Math.max(120, Math.round(strip.clientWidth * 0.7))));
        syncScroll();
      };
      scrollUp.addEventListener("click", () => scrollStep(-1));
      scrollDown.addEventListener("click", () => scrollStep(1));
      strip.addEventListener("scroll", syncScroll);
      if (typeof host.ResizeObserver === "function") new host.ResizeObserver(syncScroll).observe(strip);
      g.appendChild(stripWrap);
      g.appendChild(side);
      enhance(strip);
      enhance(timing);
      mark();
      if (typeof host.requestAnimationFrame === "function") host.requestAnimationFrame(syncScroll);
      else host.setTimeout?.(syncScroll, 0);
      syncScroll();
      return g;
    }

    let slideState = null;
    const SLIDE_SHAPES = Object.freeze([
      ["textbox", "텍스트 상자", "text-box"], ["vtextbox", "세로 텍스트 상자", "text-vertical"],
      ["ellipse", "타원", "shape-circle"], ["triangle", "삼각형", "shape-triangle"],
      ["line", "선", "shape-line"], ["lineArrow", "화살표", "shape-arrow"],
      ["rect", "직사각형", "shape-rect"], ["roundRect", "모서리가 둥근 직사각형", "shape-round"],
      ["rightArrow", "오른쪽 화살표", "shape-right-arrow"], ["leftArrow", "왼쪽 화살표", "shape-left-arrow"],
      ["callout", "사각형 설명선", "shape-callout"], ["roundCallout", "둥근 설명선", "shape-round-callout"],
      ["cloudCallout", "구름 설명선", "shape-cloud-callout"],
      ["diagonalLine", "대각선", "shape-diagonal-line"], ["diagonalArrow", "대각선 화살표", "shape-diagonal-arrow"],
      ["doubleArrow", "양방향 화살표", "shape-double-arrow"], ["elbowConnector", "꺾인 연결선", "shape-elbow-connector"],
      ["elbowArrow", "꺾인 화살표", "shape-elbow-arrow"], ["curvedArrow", "곡선 화살표", "shape-curved-arrow"],
      ["uTurnArrow", "U턴 화살표", "shape-uturn-arrow"], ["curvedConnector", "곡선 연결선", "shape-curved-connector"],
      ["arc", "호", "shape-arc"], ["wave", "물결", "shape-wave"], ["cloud", "구름", "shape-cloud"],
      ["diamond", "마름모", "shape-diamond"], ["parallelogram", "평행 사변형", "shape-parallelogram"],
      ["trapezoid", "사다리꼴", "shape-trapezoid"], ["pentagon", "오각형", "shape-pentagon"],
      ["hexagon", "육각형", "shape-hexagon"], ["heptagon", "칠각형", "shape-heptagon"],
      ["octagon", "팔각형", "shape-octagon"], ["star4", "별 4개", "shape-star4"],
      ["star5", "별 5개", "shape-star"], ["star6", "별 6개", "shape-star6"],
      ["star8", "별 8개", "shape-star8"], ["cross", "십자형", "shape-cross"],
      ["plus", "더하기", "shape-plus"], ["chevron", "갈매기형", "shape-chevron"],
      ["plaque", "명패", "shape-plaque"],
    ]);
    const LINE_SPACINGS = Object.freeze([["100", "1.0"], ["115", "1.15"], ["150", "1.5"], ["200", "2.0"]]);

    function selectedTextElements() {
      const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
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
      host.__CONSORSOFFICE_RIBBON_TABS__?.ensureClipboard?.(toolbar, "SLIDE");
      host.__CONSORSOFFICE_RIBBON_TABS__?.ensureClipboard?.(byId("icon-toolbar"), "DOC");
      const closeFixedMenus = [];
      const closeAllFixedMenus = () => {
        for (const fn of closeFixedMenus) fn(false);
      };
      function wireFixedMenu(trigger, menu, alignRight = false) {
        let viewport = null;
        function menuItems() {
          return [...menu.querySelectorAll('[role="menuitem"]')].filter((n) => !n.disabled && !n.hidden);
        }
        function onOutside(ev) {
          if (!menu.contains(ev.target) && !trigger.contains(ev.target)) close(false);
        }
        function onViewportChange() {
          close(false);
        }
        function onKeyDown(ev) {
          if (menu.hidden) return;
          if (ev.key === "Escape") {
            ev.preventDefault?.();
            ev.stopPropagation?.();
            close(true);
            return;
          }
          if (ev.key === "ArrowDown" || ev.key === "ArrowUp" || ev.key === "Home" || ev.key === "End") {
            const items = menuItems();
            if (!items.length) return;
            ev.preventDefault?.();
            const idx = items.indexOf(document.activeElement);
            let next = 0;
            if (ev.key === "Home") next = 0;
            else if (ev.key === "End") next = items.length - 1;
            else if (ev.key === "ArrowDown") next = idx < 0 ? 0 : (idx + 1) % items.length;
            else next = idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length;
            items[next]?.focus?.();
          }
        }
        function close(refocus = false) {
          if (menu.hidden) return;
          try { menu.hidePopover?.(); } catch { /* already closed */ }
          if (menu.hasAttribute("popover")) menu.removeAttribute("popover");
          menu.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
          document.removeEventListener("mousedown", onOutside, true);
          document.removeEventListener("keydown", onKeyDown, true);
          viewport?.removeEventListener("scroll", onViewportChange);
          host.removeEventListener?.("resize", onViewportChange);
          viewport = null;
          if (refocus) trigger.focus?.();
        }
        function open(focusFirst = false) {
          for (const fn of closeFixedMenus) if (fn !== close) fn(false);
          menu.hidden = false;
          trigger.setAttribute("aria-expanded", "true");
          menu.style.position = "fixed";
          menu.style.inset = "auto";
          menu.style.margin = "0";
          menu.style.zIndex = "12000";
          if (typeof menu.showPopover === "function") {
            menu.setAttribute("popover", "manual");
            try { menu.showPopover(); } catch { /* fixed fallback */ }
          }
          const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
          const rect = screenRect(trigger);
          if (rect && rect.width >= 0) {
            const menuRect = menu.getBoundingClientRect?.();
            const mw = Math.ceil((menuRect && menuRect.width > 0 ? menuRect.width : menu.offsetWidth) || (alignRight ? 312 : 120));
            const mh = Math.ceil((menuRect && menuRect.height > 0 ? menuRect.height : menu.offsetHeight) || 0);
            const winW = Number(host.innerWidth) || 0;
            const winH = Number(host.innerHeight) || 0;
            let left = alignRight ? Math.round(rect.right - mw) : Math.round(rect.left);
            if (winW > 0) left = Math.min(left, Math.max(4, Math.round(winW - mw - 4)));
            left = Math.max(4, left);
            let top = Math.round(rect.bottom + 2);
            if (winH > 0 && mh > 0 && top + mh > winH - 4) {
              top = Math.max(4, Math.round(rect.top - mh - 2));
            }
            menu.style.left = left + "px";
            menu.style.top = top + "px";
          }
          viewport = toolbar.querySelector(".tb-scroll-viewport");
          viewport?.addEventListener("scroll", onViewportChange, { passive: true });
          host.addEventListener?.("resize", onViewportChange);
          document.addEventListener("mousedown", onOutside, true);
          document.addEventListener("keydown", onKeyDown, true);
          if (focusFirst) menuItems()[0]?.focus?.();
        }
        closeFixedMenus.push(close);
        trigger.addEventListener("click", () => {
          if (menu.hidden) open(false);
          else close(false);
        });
        trigger.addEventListener("keydown", (ev) => {
          if (ev.key === "ArrowDown" && menu.hidden) {
            ev.preventDefault?.();
            open(true);
          }
        });
        return { close };
      }
      const addSlideBtn = byId("btn-add-slide");
      if (addSlideBtn && addSlideBtn.dataset.eoSplitMenu !== "1") {
        addSlideBtn.dataset.eoSplitMenu = "1";
        const wrap = el("span", "tb-split eo-home-add-slide-wrap");
        addSlideBtn.parentNode.insertBefore(wrap, addSlideBtn);
        wrap.appendChild(addSlideBtn);
        const arrow = el("button", "eo-home-add-slide-arrow");
        arrow.type = "button";
        arrow.setAttribute("aria-label", "새 슬라이드 옵션");
        arrow.title = "새 슬라이드 옵션";
        arrow.setAttribute("aria-haspopup", "menu");
        arrow.setAttribute("aria-expanded", "false");
        const chevron = el("span", "eo-chevron");
        chevron.setAttribute("aria-hidden", "true");
        arrow.appendChild(chevron);
        const menu = el("div", "menu-dropdown eo-home-add-slide-menu");
        menu.hidden = true;
        menu.setAttribute("role", "menu");
        menu.setAttribute("aria-label", arrow.getAttribute("aria-label"));
        const addSlidePopup = wireFixedMenu(arrow, menu);
        const layouts = [["titleSlide", "제목 슬라이드"], ["titleAndContent", "제목 및 내용"], ["sectionHeader", "구역 머리글"], ["twoColumn", "콘텐츠 2개"], ["comparison", "비교"], ["titleOnly", "제목만"], ["blank", "빈 화면"], ["contentWithCaption", "캡션 있는 콘텐츠"], ["pictureWithCaption", "캡션 있는 그림"]];
        for (const [value, text] of layouts) {
          const item = el("button", "md-item");
          item.type = "button";
          item.setAttribute("role", "menuitem");
          item.appendChild(el("span", "md-label", text));
          item.addEventListener("click", () => {
            addSlidePopup.close();
            addSlideBtn.click();
            const sel = byId("slide-layout-select");
            if (sel) { sel.value = value; sel.dispatchEvent(new Event("change", { bubbles: true })); }
          });
          menu.appendChild(item);
        }
        wrap.appendChild(arrow);
        wrap.appendChild(menu);
      }

      const styleGroup = groupEl("eo-home-slide-type", "글꼴");
      const strike = makeInsetButton("eo-home-format-btn", "취소선", "strikethrough", "취소선");
      strike.id = "btn-slide-home-strike";
      strike.addEventListener("click", () => host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("font-strike"));
      const sup = makeInsetButton("eo-home-format-btn", "위 첨자", "superscript", "위 첨자");
      sup.id = "btn-slide-home-sup";
      sup.addEventListener("click", () => applySlideBaseline("super"));
      const sub = makeInsetButton("eo-home-format-btn", "아래 첨자", "subscript", "아래 첨자");
      sub.id = "btn-slide-home-sub";
      sub.addEventListener("click", () => applySlideBaseline("sub"));
      styleGroup.appendChild(strike);
      styleGroup.appendChild(sub);
      styleGroup.appendChild(sup);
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
      const alignRow = el("div", "eo-home-para-row");
      const anchorBtn = makeInsetButton("eo-home-icon-btn eo-home-labeled-btn", "텍스트 맞춤", "valign-middle-slide", "텍스트 맞춤");
      anchorBtn.appendChild(el("span", "eo-home-btn-label", "텍스트 맞춤"));
      addCaret(anchorBtn);
      anchorBtn.setAttribute("aria-haspopup", "menu");
      anchorBtn.setAttribute("aria-expanded", "false");
      const anchorMenu = el("div", "menu-dropdown eo-home-inline-menu");
      anchorMenu.hidden = true;
      anchorMenu.setAttribute("role", "menu");
      anchorMenu.setAttribute("aria-label", "텍스트 맞춤");
      const anchorPopup = wireFixedMenu(anchorBtn, anchorMenu);
      for (const [value, text] of [["top", "위쪽"], ["middle", "가운데"], ["bottom", "아래쪽"]]) {
        const item = el("button", "md-item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.appendChild(el("span", "md-label", text));
        item.addEventListener("click", () => { anchorPopup.close(); host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("text-anchor:" + value); });
        anchorMenu.appendChild(item);
      }
      alignRow.appendChild(anchorBtn);
      alignRow.appendChild(anchorMenu);
      paraGroup.appendChild(alignRow);
      const spacingRow = el("div", "eo-home-para-row eo-home-spacing-row");
      const spacingIcon = iconSlot("line-spacing");
      spacingRow.appendChild(spacingIcon);
      spacingRow.appendChild(el("span", "eo-home-btn-label", "선 및 단락 간격"));
      spacingRow.appendChild(spacing);
      paraGroup.appendChild(spacingRow);
      const dirRow = el("div", "eo-home-para-row");
      const dirBtn = makeInsetButton("eo-home-icon-btn eo-home-labeled-btn", "텍스트 방향", "text-direction", "텍스트 방향");
      dirBtn.appendChild(el("span", "eo-home-btn-label", "텍스트 방향"));
      addCaret(dirBtn);
      dirBtn.setAttribute("aria-haspopup", "menu");
      dirBtn.setAttribute("aria-expanded", "false");
      const dirMenu = el("div", "menu-dropdown eo-home-inline-menu");
      dirMenu.hidden = true;
      dirMenu.setAttribute("role", "menu");
      dirMenu.setAttribute("aria-label", "텍스트 방향");
      const dirPopup = wireFixedMenu(dirBtn, dirMenu);
      for (const [value, text] of [["horz", "가로"], ["rotate90", "세로"], ["stacked", "세로 쌓기"]]) {
        const item = el("button", "md-item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.appendChild(el("span", "md-label", text));
        item.addEventListener("click", () => { dirPopup.close(); host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("text-dir:" + value); });
        dirMenu.appendChild(item);
      }
      dirRow.appendChild(dirBtn);
      dirRow.appendChild(dirMenu);
      const orderBack = makeInsetButton("eo-home-icon-btn", "뒤로 보내기", "layout-backward", "뒤로 보내기");
      orderBack.addEventListener("click", () => host.__CONSORSOFFICE_SLIDE_CONTEXT_MENU__?.runCanvasAction?.("send-backward"));
      const orderFront = makeInsetButton("eo-home-icon-btn", "앞으로 가져오기", "layout-forward", "앞으로 가져오기");
      orderFront.addEventListener("click", () => host.__CONSORSOFFICE_SLIDE_CONTEXT_MENU__?.runCanvasAction?.("bring-forward"));
      dirRow.appendChild(orderBack);
      dirRow.appendChild(orderFront);
      paraGroup.appendChild(dirRow);
      styleTrack.appendChild(paraGroup);

      // SLIDE 홈 단일 80px 리본: 참조 앱 배치처럼 #slide-style-bar를 글꼴 2줄 + 단락(맞춤·3줄)로 묶어 #slide-toolbar 안에 합친다.
      const sbGroups = [...styleTrack.querySelectorAll(":scope > .sb-group")];
      if (sbGroups.length >= 2) {
        const fontStack = el("div", "eo-home-slide-font-stack");
        fontStack.setAttribute("role", "group");
        fontStack.setAttribute("aria-label", "글꼴");
        fontStack.title = "글꼴";
        fontStack.appendChild(sbGroups[0]);
        fontStack.appendChild(sbGroups[1]);
        styleTrack.insertBefore(fontStack, styleTrack.firstChild);
      }
      if (sbGroups.length >= 3) {
        const paraStack = el("div", "eo-home-slide-para-stack");
        paraStack.setAttribute("role", "group");
        paraStack.setAttribute("aria-label", "단락");
        paraStack.title = "단락";
        paraStack.appendChild(sbGroups[2]);
        paraStack.appendChild(paraGroup);
        styleTrack.appendChild(paraStack);
      }

      const shapeGroup = groupEl("eo-home-slide-shapes", "그리기");
      const grid = el("div", "eo-shape-gallery");
      grid.setAttribute("role", "group");
      grid.setAttribute("aria-label", "도형 갤러리");
      const lineShapes = new Set(["line", "lineArrow", "diagonalLine", "diagonalArrow", "doubleArrow", "elbowConnector", "elbowArrow", "curvedArrow", "uTurnArrow", "curvedConnector", "arc", "wave"]);
      const insertShape = (shape) => {
        const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
        if (!canvas) return;
        const stage = canvas.stageSize?.() || { w: 960, h: 540 };
        const n = canvas.getElements?.().length || 0;
        const offset = (n % 6) * 16;
        if (shape === "textbox") {
          canvas.addElement({
            kind: "textbox", x: Math.round(stage.w * 0.25) + offset, y: Math.round(stage.h * 0.25) + offset,
            w: 200, h: 70, text: "텍스트", fontSizePt: 18,
          });
          return;
        }
        if (shape === "vtextbox") {
          canvas.addElement({
            kind: "textbox", x: Math.round(stage.w * 0.25) + offset, y: Math.round(stage.h * 0.25) + offset,
            w: 70, h: 180, text: "세로 텍스트", fontSizePt: 18, textDir: "rotate90",
          });
          return;
        }
        const thin = lineShapes.has(shape);
        const w = thin ? 150 : 140;
        const h = thin ? 20 : 90;
        const text = shape === "callout" || shape === "roundCallout" || shape === "cloudCallout" ? "설명" : "";
        canvas.addElement({
          kind: "shape", shapeType: shape, x: Math.round(stage.w * 0.25) + offset, y: Math.round(stage.h * 0.25) + offset,
          w, h, text, fill: thin ? "" : "4472C4", stroke: "1D4ED8", strokeWidthPt: 1.5,
        });
      };
      for (const [shape, label, icon] of SLIDE_SHAPES) {
        const btn = makeInsetButton("eo-shape-tile", label, icon, label);
        btn.dataset.shape = shape;
        btn.addEventListener("click", () => insertShape(shape));
        grid.appendChild(btn);
      }
      const scrollCol = el("div", "eo-shape-scroll");
      const scrollBtn = (cls, label, icon) => {
        const b = el("button", "eo-shape-scroll-btn " + cls);
        b.type = "button";
        b.setAttribute("aria-label", label);
        b.title = label;
        b.appendChild(iconSlot(icon));
        return b;
      };
      const prev = scrollBtn("eo-shape-scroll-prev", "이전 도형", "chevron-up");
      const next = scrollBtn("eo-shape-scroll-next", "다음 도형", "chevron-down");
      const all = scrollBtn("eo-shape-scroll-all", "다른 도형", "chevron-down");
      all.setAttribute("aria-haspopup", "menu");
      all.setAttribute("aria-expanded", "false");
      const page = (dir) => {
        const tiles = [...grid.querySelectorAll(".eo-shape-tile")];
        const active = tiles.indexOf(grid.ownerDocument.activeElement);
        const step = 13;
        const idx = active < 0 ? (dir > 0 ? 0 : tiles.length - 1) : (active + dir * step + tiles.length) % tiles.length;
        tiles[idx]?.focus?.();
        tiles[idx]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      };
      prev.addEventListener("click", () => page(-1));
      next.addEventListener("click", () => page(1));
      const galleryMenu = el("div", "eo-shape-gallery-menu");
      galleryMenu.id = "eo-shape-gallery-menu";
      galleryMenu.hidden = true;
      galleryMenu.setAttribute("role", "menu");
      galleryMenu.setAttribute("aria-label", all.getAttribute("aria-label"));
      const galleryPopup = wireFixedMenu(all, galleryMenu, true);
      for (const [shape, label, icon] of SLIDE_SHAPES) {
        const item = el("button", "eo-shape-menu-item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.dataset.shape = shape;
        item.appendChild(iconSlot(icon));
        item.appendChild(el("span", "eo-shape-menu-label", label));
        item.addEventListener("click", () => { insertShape(shape); galleryPopup.close(); });
        galleryMenu.appendChild(item);
      }
      scrollCol.appendChild(prev);
      scrollCol.appendChild(next);
      scrollCol.appendChild(all);
      scrollCol.appendChild(galleryMenu);
      shapeGroup.appendChild(grid);
      shapeGroup.appendChild(scrollCol);
      const fieldGrid = toolbarTrack.querySelector(":scope > .sb-field-grid");
      const showGroup = [...toolbarTrack.querySelectorAll(":scope > .tb-group")].find((g) => g.querySelector("#btn-slide-show"));
      const anchor = fieldGrid || showGroup;
      if (anchor && anchor.parentNode) {
        anchor.parentNode.insertBefore(styleBar, anchor);
        anchor.parentNode.insertBefore(shapeGroup, anchor);
      } else {
        toolbarTrack.appendChild(styleBar);
        toolbarTrack.appendChild(shapeGroup);
      }

      enhance(styleGroup);
      enhance(paraGroup);
      enhance(shapeGroup);
      slideState = { styleGroup, paraGroup, shapeGroup, closeMenus: closeAllFixedMenus };
      return slideState;
    }

    function closeSlideMenus() {
      slideState?.closeMenus?.();
    }

    return { attachSizeMenu, buildThemeGallery, buildDocThemeGallery, buildTransitionGroup, ensureSlide, closeSlideMenus };
  };

host.__CONSORSOFFICE_RIBBON_TABS_EXTRAS__ = function (u) {
  const { document, host, el, iconSlot, clickMenu, makeSelect, enhance, wireMenuKeys } = u;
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
      ["randomBar", "무작위 선", "anim-fx-random-bar"],
      ["wedge", "쐐기", "anim-fx-wedge"],
      ["bounce", "바운스", "anim-fx-bounce"],
      ["growAndTurn", "확대 및 회전", "anim-fx-grow-and-turn"],
    ]);

    function makeAnimButton(label, display, icon, target) {
      const btn = el("button", "eo-ribbon-btn" + (String(display).includes("\n") ? " eo-ribbon-btn-multiline" : ""));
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
            const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
            canvas?.mutateWithUndo?.(() => {
              const slide = canvas.currentSlide?.();
              if (!slide || !Array.isArray(slide.anims) || slide.anims.length === 0) return false;
              slide.anims = [];
              return true;
            });
            return;
          }
          host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("anim:" + (cls || "entrance") + ":" + effect);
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
      actions.appendChild(makeAnimButton("효과 옵션", "효과\n옵션", "anim-effect-options", '.md-item[data-slide-act="anim-options"]'));
      actions.appendChild(makeAnimButton("애니메이션 추가", "애니메이션\n추가", "anim-add", '.md-item[data-slide-act="anim:entrance:fade"]'));
      const windowBtn = makeAnimButton("애니메이션 창", "애니메이션\n창", "anim-window", '.md-item[data-slide-act="anim-pane"]');
      const painter = document.getElementById("btn-slide-anim-painter");
      if (painter) {
        const painterLabel = painter.querySelector(".eo-ribbon-btn-label");
        if (painterLabel) painterLabel.textContent = "애니메이션\n복사";
        painter.classList.add("eo-ribbon-btn-multiline");
        actions.appendChild(painter);
      }
      actions.appendChild(windowBtn);
      body.appendChild(actions);
      const timing = el("div", "eo-ribbon-animation-timing eo-ribbon-timing");
      const play = el("button", "eo-ribbon-anim-play");
      play.type = "button";
      play.setAttribute("aria-label", "애니메이션 미리보기");
      play.title = "애니메이션 미리보기";
      play.appendChild(iconSlot("anim-play"));
      play.addEventListener("click", () => clickMenu('.md-item[data-slide-act="anim-preview"]'));
      timing.appendChild(play);
      const makeTime = (id, label) => {
        const wrap = el("span", "eo-ribbon-timing-field");
        const cap = el("span", "eo-ribbon-field-label", label + ":");
        wrap.appendChild(cap);
        const input = el("input", "eo-ribbon-time-input");
        input.type = "number";
        input.setAttribute("type", "number");
        input.id = id;
        input.min = "0";
        input.max = "60";
        input.step = "0.25";
        input.setAttribute("min", "0");
        input.setAttribute("max", "60");
        input.setAttribute("step", "0.25");
        input.setAttribute("aria-label", label + " (초)");
        wrap.appendChild(input);
        wrap.appendChild(el("span", "dialog-unit", "초"));
        host.__CONSORSOFFICE_NUMBER_STEPPER__?.enhanceNumberField?.(document, input);
        return { wrap, input };
      };
      const dur = makeTime("slide-ribbon-anim-duration", "재생 시간");
      dur.input.value = "0.50";
      timing.appendChild(dur.wrap);
      const startWrap = el("span", "eo-ribbon-timing-field");
      startWrap.appendChild(el("span", "eo-ribbon-field-label", "시작:"));
      const startSelect = makeSelect("slide-ribbon-anim-start", "애니메이션 시작", [
        ["onClick", "클릭할 때"], ["withPrevious", "이전 효과와 함께"], ["afterPrevious", "이전 효과 다음에"],
      ], (next) => {
        const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
        canvas?.mutateWithUndo?.(() => {
          const anims = canvas.currentSlide?.()?.anims || [];
          const last = anims[anims.length - 1];
          if (!last) return false;
          last.start = ["onClick", "withPrevious", "afterPrevious"].includes(next) ? next : "onClick";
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
      const delay = makeTime("slide-ribbon-anim-delay", "지연 시간");
      delay.input.value = "0.00";
      timing.appendChild(delay.wrap);
      const applyTime = () => {
        const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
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

  return { SLIDE_ANIM_EFFECTS, buildSlideAnimationTab };
};
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
