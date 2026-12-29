// ConsorsOffice SLIDE·BOARD 공간 캔버스 커서 좌표 변환 및 요소 위치 화면 이동 헬퍼 (PD-534).
// 도형 배치·이동 시 대상 요소가 뷰포트 밖에 있거나 가장자리에 걸쳐 있으면 화면을 부드럽게 이동하고,
// 움직임 줄이기(prefers-reduced-motion)가 켜져 있으면 즉시 맞춘다.

(function (host) {
  "use strict";

  const BOARD_MARGIN_PX = 64;
  const BOARD_MIN_ZOOM = 25;
  const BOARD_MAX_ZOOM = 400;
  const BOARD_PAN_LIMIT = 100000;
  const PAN_DURATION_MS = 260;
  const SLIDE_MARGIN_PX = 40;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const isValidBounds = (b) => Boolean(
    b && Number.isFinite(Number(b.x)) && Number.isFinite(Number(b.y))
    && Number.isFinite(Number(b.w)) && Number.isFinite(Number(b.h))
    && Number(b.w) > 0 && Number(b.h) > 0,
  );

  /** 두 세계 사각형을 모두 포함하는 최소 외접 사각형을 계산한다. */
  function unionBounds(a, b) {
    const hasA = isValidBounds(a);
    const hasB = isValidBounds(b);
    if (!hasA && !hasB) return null;
    if (!hasA) return { x: Number(b.x), y: Number(b.y), w: Number(b.w), h: Number(b.h) };
    if (!hasB) return { x: Number(a.x), y: Number(a.y), w: Number(a.w), h: Number(a.h) };
    const minX = Math.min(Number(a.x), Number(b.x));
    const minY = Math.min(Number(a.y), Number(b.y));
    const maxX = Math.max(Number(a.x) + Number(a.w), Number(b.x) + Number(b.w));
    const maxY = Math.max(Number(a.y) + Number(a.h), Number(b.y) + Number(b.h));
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }

  /** BOARD 세계 좌표 사각형을 현재 뷰포트(panX, panY, zoom) 기준 화면 사각형으로 변환한다. */
  function worldRectToScreen(frame, viewport, canvasRect) {
    if (!isValidBounds(frame) || !viewport || !canvasRect) return null;
    const scale = clamp(Number(viewport.zoom) || 100, BOARD_MIN_ZOOM, BOARD_MAX_ZOOM) / 100;
    return {
      left: canvasRect.left + Number(viewport.panX || 0) + Number(frame.x) * scale,
      top: canvasRect.top + Number(viewport.panY || 0) + Number(frame.y) * scale,
      width: Math.max(1, Number(frame.w) * scale),
      height: Math.max(1, Number(frame.h) * scale),
    };
  }

  /**
   * BOARD에서 `bounds`({ x, y, w, h })가 뷰포트 안에 편안히 보이도록 목표 뷰포트({ panX, panY, zoom })를 계산한다.
   * 이미 충분한 여백 안에 있으면 `needed: false`를 돌려 불필요한 카메라 이동을 피한다.
   */
  function computeBoardFocusViewport(currentViewport, bounds, canvasSize, { margin = BOARD_MARGIN_PX } = {}) {
    const vp = {
      panX: Number(currentViewport?.panX) || 0,
      panY: Number(currentViewport?.panY) || 0,
      zoom: clamp(Number(currentViewport?.zoom) || 100, BOARD_MIN_ZOOM, BOARD_MAX_ZOOM),
    };
    if (!isValidBounds(bounds) || !canvasSize || canvasSize.width <= 0 || canvasSize.height <= 0) {
      return { needed: false, from: vp, viewport: vp };
    }
    const scale = vp.zoom / 100;
    const localLeft = vp.panX + bounds.x * scale;
    const localTop = vp.panY + bounds.y * scale;
    const localRight = localLeft + bounds.w * scale;
    const localBottom = localTop + bounds.h * scale;
    const padX = Math.min(margin, canvasSize.width * 0.2);
    const padY = Math.min(margin, canvasSize.height * 0.2);

    const visibleInside =
      localLeft >= padX
      && localTop >= padY
      && localRight <= canvasSize.width - padX
      && localBottom <= canvasSize.height - padY;
    if (visibleInside) {
      return { needed: false, from: vp, viewport: vp };
    }

    const availW = Math.max(80, canvasSize.width - padX * 2);
    const availH = Math.max(80, canvasSize.height - padY * 2);
    const fitScale = Math.min(availW / Math.max(1, bounds.w), availH / Math.max(1, bounds.h));
    const nextScale = fitScale < scale
      ? clamp(fitScale, BOARD_MIN_ZOOM / 100, BOARD_MAX_ZOOM / 100)
      : scale;
    const nextZoom = clamp(Math.round(nextScale * 100), BOARD_MIN_ZOOM, BOARD_MAX_ZOOM);
    const effectiveScale = nextZoom / 100;
    const centerX = bounds.x + bounds.w / 2;
    const centerY = bounds.y + bounds.h / 2;
    const nextPanX = round2(clamp(canvasSize.width / 2 - centerX * effectiveScale, -BOARD_PAN_LIMIT, BOARD_PAN_LIMIT));
    const nextPanY = round2(clamp(canvasSize.height / 2 - centerY * effectiveScale, -BOARD_PAN_LIMIT, BOARD_PAN_LIMIT));

    return {
      needed: Math.abs(nextPanX - vp.panX) > 1 || Math.abs(nextPanY - vp.panY) > 1 || nextZoom !== vp.zoom,
      from: vp,
      viewport: { panX: nextPanX, panY: nextPanY, zoom: nextZoom },
    };
  }

  /** BOARD 스튜디오 카메라를 대상 세계 사각형 위치로 이동한다. */
  async function panBoardToBounds(studio, bounds, { canvasRect, cursor, reducedMotion = false, duration = PAN_DURATION_MS, canAutoScroll } = {}) {
    if (typeof canAutoScroll === "function" && canAutoScroll() === false) return false;
    const hooks = studio?._styleHooks;
    const mutable = hooks?.getMutableState?.();
    if (!mutable?.viewport || !canvasRect || !bounds) return false;
    const plan = computeBoardFocusViewport(mutable.viewport, bounds, canvasRect);
    if (!plan.needed) return false;

    const applyAt = (t) => {
      mutable.viewport.panX = round2(plan.from.panX + (plan.viewport.panX - plan.from.panX) * t);
      mutable.viewport.panY = round2(plan.from.panY + (plan.viewport.panY - plan.from.panY) * t);
      mutable.viewport.zoom = clamp(Math.round(plan.from.zoom + (plan.viewport.zoom - plan.from.zoom) * t), BOARD_MIN_ZOOM, BOARD_MAX_ZOOM);
      hooks.applyViewportTransform?.({ syncHost: false });
    };

    if (reducedMotion || !cursor?.animate || duration <= 0) {
      applyAt(1);
      return true;
    }
    await cursor.animate(duration, applyAt);
    return true;
  }

  /** SLIDE 무대 스크롤 컨테이너를 찾아 대상 사각형이 뷰포트 안에 들어오도록 스크롤 목표를 계산한다. */
  function findSlideScrollContainer(stageEl) {
    let cur = stageEl?.parentElement || null;
    while (cur) {
      const scrollableX = (cur.scrollWidth || 0) > (cur.clientWidth || 0) + 2;
      const scrollableY = (cur.scrollHeight || 0) > (cur.clientHeight || 0) + 2;
      if (scrollableX || scrollableY) return cur;
      if (cur.id === "pane-slide") return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function computeScrollFocus(containerRect, scrollPos, targetRect, { margin = SLIDE_MARGIN_PX, maxLeft = Infinity, maxTop = Infinity } = {}) {
    if (!containerRect || !targetRect) return { needed: false, left: scrollPos?.left || 0, top: scrollPos?.top || 0 };
    const padX = Math.min(margin, Math.max(0, (containerRect.width || 0) * 0.15));
    const padY = Math.min(margin, Math.max(0, (containerRect.height || 0) * 0.15));
    const inside =
      targetRect.left >= containerRect.left + padX
      && targetRect.top >= containerRect.top + padY
      && targetRect.left + targetRect.width <= containerRect.left + containerRect.width - padX
      && targetRect.top + targetRect.height <= containerRect.top + containerRect.height - padY;
    if (inside) return { needed: false, left: scrollPos.left, top: scrollPos.top };

    const targetCenterX = targetRect.left + targetRect.width / 2;
    const targetCenterY = targetRect.top + targetRect.height / 2;
    const viewCenterX = containerRect.left + containerRect.width / 2;
    const viewCenterY = containerRect.top + containerRect.height / 2;
    const hiLeft = Number.isFinite(maxLeft) ? Math.max(0, maxLeft) : Infinity;
    const hiTop = Number.isFinite(maxTop) ? Math.max(0, maxTop) : Infinity;
    const nextLeft = clamp(Math.round((scrollPos.left || 0) + (targetCenterX - viewCenterX)), 0, hiLeft);
    const nextTop = clamp(Math.round((scrollPos.top || 0) + (targetCenterY - viewCenterY)), 0, hiTop);
    return {
      needed: Math.abs(nextLeft - (scrollPos.left || 0)) > 1 || Math.abs(nextTop - (scrollPos.top || 0)) > 1,
      left: nextLeft,
      top: nextTop,
    };
  }

  /** SLIDE 요소 추가·이동 위치가 보이도록 무대 컨테이너를 이동한다. */
  async function focusSlideArea(stageEl, targetRect, { cursor, reducedMotion = false, duration = PAN_DURATION_MS, canAutoScroll } = {}) {
    if (typeof canAutoScroll === "function" && canAutoScroll() === false) return false;
    const container = findSlideScrollContainer(stageEl);
    if (!container || typeof container.getBoundingClientRect !== "function" || !targetRect) {
      stageEl?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return false;
    }
    const cRect = container.getBoundingClientRect();
    const fromLeft = Number(container.scrollLeft) || 0;
    const fromTop = Number(container.scrollTop) || 0;
    const maxLeft = Math.max(0, (Number(container.scrollWidth) || 0) - (Number(container.clientWidth) || 0));
    const maxTop = Math.max(0, (Number(container.scrollHeight) || 0) - (Number(container.clientHeight) || 0));
    const plan = computeScrollFocus(cRect, { left: fromLeft, top: fromTop }, targetRect, { maxLeft, maxTop });
    if (!plan.needed) return false;

    const applyAt = (t) => {
      container.scrollLeft = Math.round(fromLeft + (plan.left - fromLeft) * t);
      container.scrollTop = Math.round(fromTop + (plan.top - fromTop) * t);
    };
    if (reducedMotion || !cursor?.animate || duration <= 0) {
      applyAt(1);
      return true;
    }
    await cursor.animate(duration, applyAt);
    return true;
  }

  host.__CONSORSOFFICE_COPILOT_SPATIAL__ = Object.freeze({
    BOARD_MARGIN_PX,
    PAN_DURATION_MS,
    unionBounds,
    worldRectToScreen,
    computeBoardFocusViewport,
    panBoardToBounds,
    findSlideScrollContainer,
    computeScrollFocus,
    focusSlideArea,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
