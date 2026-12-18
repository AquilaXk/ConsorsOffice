// 홈 리본 보조 빌더: 크기 콤보 목록과 SLIDE 디자인·화면 전환 리본 갤러리.
// ribbon-home.js의 공통 DOM·아이콘 헬퍼를 인자로 받아 같은 동작을 유지한다.
(function (host) {
  "use strict";

  host.__EASYOFFICE_RIBBON_HOME_EXTRAS__ = function (u) {
    const { SIZE_LIST, document, el, byId, fire, iconSlot, clickMenu, enhance, groupEl, makeInsetButton } = u;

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

    // ---- C06·C28 탭 껍데기: 테마·화면 전환 리본 갤러리 ----------------------------------------------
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

    return { attachSizeMenu, buildThemeGallery, buildTransitionGroup };
  };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
