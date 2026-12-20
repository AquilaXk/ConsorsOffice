(function (host) {
  "use strict";

  // 슬라이드 썸네일 레일(3단계 C20, PD-502): 왼쪽 레일의 각 슬라이드 단추는 실제 슬라이드 프레임
  // (`slide-studio.js` `buildFrame`)을 16:9 상자에 축소해 그린다. 텍스트 요약은 두지 않는다.
  // 대형 덱에서는 보이는 창과 활성 슬라이드 주변만 프레임을 붙이고 나머지는 빈 종이 상자로 둔다
  // (가상화·지연 렌더). 스크롤·크기 변경 때 보이는 창을 다시 계산한다.
  const MAX_MOUNTED = 16;
  const FALLBACK_VISIBLE = 8;
  const FALLBACK_PITCH = 131;

  function createSlideThumbView({ document, list, deck, getAspect, getOrientation, buildFrame }) {
    if (!document || !list) return null;
    const overviewMath = host.__CONSORSOFFICE_SLIDE_OVERVIEW_MATH__;
    const stageSize = host.__CONSORSOFFICE_SLIDE_STAGE_SIZE__;
    let lastActive = -1;
    let pendingFrame = null;
    let bound = false;

    const allThumbs = () => [...list.querySelectorAll(".slide-thumb")];
    const thumbIndex = (btn) => Number(btn.dataset.slideIdx);

    function signatureOf(slide, idx) {
      if (overviewMath?.sigOf) return overviewMath.sigOf(slide || {}, idx);
      return String(idx) + "|" + (slide?.title || "") + "|" + (slide?.lower || "");
    }

    function frameKey(slide, idx, aspect, orientation) {
      return signatureOf(slide, idx) + "|" + aspect + "|" + orientation;
    }

    function unmount(btn) {
      const preview = btn.querySelector(".slide-thumb-preview");
      if (preview && preview.firstChild) preview.replaceChildren();
      delete btn.thumbPreviewKey;
      btn.dataset.previewMounted = "false";
    }

    function mount(btn, slide, idx, aspect, orientation) {
      const preview = btn.querySelector(".slide-thumb-preview");
      if (!preview) return;
      const key = frameKey(slide, idx, aspect, orientation);
      if (btn.thumbPreviewKey === key && preview.firstChild) {
        btn.dataset.previewMounted = "true";
        return;
      }
      btn.thumbPreviewKey = key;
      stageSize?.applyStageSize?.(preview, aspect, orientation);
      const frame = buildFrame(slide, idx);
      preview.replaceChildren(frame);
      btn.dataset.previewMounted = "true";
    }

    function measuredPitch(thumbs) {
      for (const btn of thumbs) {
        if (btn.hidden) continue;
        const r = btn.getBoundingClientRect?.();
        if (r && r.height > 0) return r.height;
      }
      return FALLBACK_PITCH;
    }

    // Slide indices inside the mounted window: the visible buttons of the list plus the active one.
    function visibleIndices(thumbs, activeIdx) {
      const visible = thumbs.filter((btn) => !btn.hidden && btn.dataset.slideIdx !== undefined);
      if (visible.length === 0) return new Set();
      const active = Number.isInteger(activeIdx) ? activeIdx : -1;
      const clientHeight = Number(list.clientHeight) || 0;
      const scrollTop = Math.max(0, Number(list.scrollTop) || 0);
      const pitch = measuredPitch(thumbs);
      if (clientHeight <= 0) {
        const order = visible.map(thumbIndex);
        const at = Math.floor(scrollTop / pitch);
        const windowSize = Math.min(FALLBACK_VISIBLE, order.length);
        const out = new Set(order.slice(at, at + windowSize));
        for (let p = Math.max(0, at - 1); p < Math.min(order.length, at + windowSize + 1); p += 1) out.add(order[p]);
        if (order.includes(active)) out.add(active);
        while (out.size > MAX_MOUNTED) out.delete([...out][0]);
        return out;
      }
      const first = Math.max(0, Math.floor((scrollTop - pitch) / pitch));
      const last = Math.min(visible.length - 1, Math.ceil((scrollTop + clientHeight + pitch) / pitch) + 1);
      const out = new Set();
      for (let p = first; p <= last && out.size < MAX_MOUNTED; p += 1) out.add(thumbIndex(visible[p]));
      if (active >= 0 && visible.some((btn) => thumbIndex(btn) === active) && out.size < MAX_MOUNTED) out.add(active);
      return out;
    }

    function update(activeIdx) {
      const thumbs = allThumbs();
      if (thumbs.length === 0) return false;
      lastActive = Number.isInteger(activeIdx) ? activeIdx : -1;
      const aspect = typeof getAspect === "function" ? getAspect() : "16:9";
      const orientation = typeof getOrientation === "function" ? getOrientation() : "landscape";
      const shown = visibleIndices(thumbs, lastActive);
      for (const btn of thumbs) {
        const idx = thumbIndex(btn);
        const slide = btn._slide || deck[idx];
        if (!slide || btn.hidden || !shown.has(idx)) {
          unmount(btn);
          continue;
        }
        mount(btn, slide, idx, aspect, orientation);
      }
      return true;
    }

    function scheduleUpdate() {
      if (pendingFrame !== null) return;
      if (typeof host.requestAnimationFrame === "function") {
        pendingFrame = host.requestAnimationFrame(() => {
          pendingFrame = null;
          update(lastActive);
        });
        return;
      }
      update(lastActive);
    }

    function bind() {
      if (bound) return;
      bound = true;
      list.addEventListener("scroll", scheduleUpdate, { passive: true });
      const RO = host.ResizeObserver;
      if (typeof RO === "function") new RO(scheduleUpdate).observe(list);
    }

    return { update, bind, scheduleUpdate };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_THUMB_VIEW__ = createSlideThumbView;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
