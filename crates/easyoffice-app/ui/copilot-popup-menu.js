// EasyOffice 코파일럿 팝업·앵커 표면 제어기 (WAI-ARIA menu/menuitemradio, 뷰포트 좌표 솔버) (PD-388, PD-476).

(function (host) {
  "use strict";

  const POPUP_OFFSET_PX = 6;
  const ANCHOR_OFFSET_PX = 8;
  const VIEWPORT_PAD_PX = 8;

  /**
   * 순수 좌표 솔버: 기준 사각형(`anchor`), 표면 크기(`surface`), 뷰포트(`viewport`)로부터
   * 수직 방향(`top` | `bottom`)과 고정 좌표(`left`, `top`)를 계산한다.
   */
  function resolveSurfaceRect(anchor, surface, viewport, opts) {
    const gap = typeof opts.gap === "number" ? opts.gap : POPUP_OFFSET_PX;
    const preferUp = opts.preferred === "up";
    const roomBelow = viewport.height - VIEWPORT_PAD_PX - (anchor.bottom + gap);
    const roomAbove = anchor.top - gap - VIEWPORT_PAD_PX;

    let openUp = preferUp;
    if (!openUp && surface.height > roomBelow && roomAbove > roomBelow) openUp = true;
    else if (openUp && surface.height > roomAbove && roomBelow > roomAbove) openUp = false;

    const top = openUp
      ? Math.max(VIEWPORT_PAD_PX, anchor.top - gap - surface.height)
      : anchor.bottom + gap;

    let x = anchor.left;
    if (opts.align === "end") x = anchor.right - surface.width;
    else if (opts.align === "center") x = anchor.left + (anchor.width - surface.width) / 2;
    const maxLeft = viewport.width - surface.width - VIEWPORT_PAD_PX;
    const left = Math.max(VIEWPORT_PAD_PX, Math.min(x, maxLeft));

    return { left, top, side: openUp ? "top" : "bottom" };
  }

  /** 고정 위치 팝업 표면을 뷰포트 안에 배치한다. */
  function placeMenu({ view, menu, box, preferred, gap = POPUP_OFFSET_PX, align }) {
    const rect = resolveSurfaceRect(
      box,
      { width: menu.offsetWidth || 0, height: menu.offsetHeight || 0 },
      { width: Number(view.innerWidth) || 0, height: Number(view.innerHeight) || 0 },
      { preferred, gap, align },
    );
    menu.style.left = rect.left + "px";
    menu.style.bottom = "auto";
    menu.style.top = rect.top + "px";
    menu.dataset.side = rect.side;
  }

  function listInteractiveItems(container) {
    return Array.from(container.querySelectorAll("button")).filter((el) => !el.disabled && !el.hidden);
  }

  /**
   * 단일 상태 머신 기반 팝업 표면 제어기: 열림/닫힘, `aria-expanded` 동기화,
   * 외부 포인터 클릭·창 크기 변경 시 닫힘, 키보드 로빙 포커스를 통합 관리한다.
   */
  function createSurfaceController({ document, menu, enableArrowNav }) {
    const view = document.defaultView || host;
    let activeTrigger = null;

    const isOpen = () => activeTrigger !== null;

    function close(returnFocus = false) {
      if (!activeTrigger) return;
      const trigger = activeTrigger;
      activeTrigger = null;
      menu.hidden = true;
      trigger.setAttribute?.("aria-expanded", "false");
      if (returnFocus) trigger.focus?.();
    }

    function openFor(trigger, layout) {
      if (activeTrigger) close(false);
      activeTrigger = trigger;
      menu.hidden = false;
      trigger.setAttribute?.("aria-expanded", "true");
      placeMenu({
        view,
        menu,
        box: trigger.getBoundingClientRect(),
        preferred: layout.preferred,
        gap: layout.gap,
        align: layout.align,
      });
      listInteractiveItems(menu)[0]?.focus?.();
    }

    function stepFocus(key) {
      const buttons = listInteractiveItems(menu);
      if (buttons.length === 0) return;
      const idx = buttons.indexOf(document.activeElement);
      const count = buttons.length;
      const target = key === "Home"
        ? 0
        : key === "End"
          ? count - 1
          : key === "ArrowDown"
            ? (idx < 0 ? 0 : (idx + 1) % count)
            : (idx <= 0 ? count - 1 : idx - 1);
      buttons[target].focus?.();
    }

    menu.addEventListener("click", (ev) => {
      if (ev.target?.closest?.("button")) close(false);
    });
    menu.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        close(true);
        return;
      }
      if (enableArrowNav && (ev.key === "ArrowDown" || ev.key === "ArrowUp" || ev.key === "Home" || ev.key === "End")) {
        ev.preventDefault();
        stepFocus(ev.key);
      }
    });
    document.addEventListener("mousedown", (ev) => {
      if (!activeTrigger) return;
      if (!menu.contains(ev.target) && !activeTrigger.contains?.(ev.target)) close(false);
    });
    view.addEventListener?.("resize", () => {
      if (activeTrigger) close(false);
    });

    return { openFor, close, isOpen };
  }

  function createPopupMenu({ document, trigger, menu, placement = "down", align = "end", gap = POPUP_OFFSET_PX, onOpen }) {
    const surface = createSurfaceController({ document, menu, enableArrowNav: true });
    trigger.addEventListener("click", () => {
      if (surface.isOpen()) {
        surface.close(false);
        return;
      }
      onOpen?.();
      surface.openFor(trigger, { preferred: placement, gap, align });
    });
    return { close: surface.close, isOpen: surface.isOpen };
  }

  function createAnchoredMenu({ document, menu }) {
    const surface = createSurfaceController({ document, menu, enableArrowNav: false });
    function open(anchor, items) {
      menu.replaceChildren(...items);
      surface.openFor(anchor, { preferred: "down", gap: ANCHOR_OFFSET_PX, align: "center" });
    }
    return { open, close: surface.close, isOpen: surface.isOpen };
  }

  host.__EASYOFFICE_COPILOT_POPUP__ = { createPopupMenu, createAnchoredMenu, placeMenu };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
