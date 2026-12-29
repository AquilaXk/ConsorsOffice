// ConsorsOffice 코파일럿 60fps 가시 뷰포트 스윕 렌더러 (SHEET Canvas 2D 오버레이 · DOC 컴포지터 전용).
// 변경 행 수(50행~50,000행+)와 무관하게 고정 시간(450~900ms, 기본 600ms, cubicEaseOut)으로 가시 영역만 그린다.
// `prefers-reduced-motion: reduce` 환경에서는 스윕 애니메이션을 생략하고 정적 diff 테두리로 즉시 스냅한다 (WCAG 2.3.1).

(function (host) {
  "use strict";

  const MIN_SWEEP_MS = 450;
  const DEFAULT_SWEEP_MS = 600;
  const MAX_SWEEP_MS = 900;
  const SWEEP_BAND_HEIGHT = 36;
  const MAX_VISIBLE_DRAW_CELLS = 2400;

  const cubicEaseOut = (t) => {
    const clamped = Math.max(0, Math.min(1, Number(t) || 0));
    return 1 - (1 - clamped) ** 3;
  };

  function clampDurationMs(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_SWEEP_MS;
    return Math.max(MIN_SWEEP_MS, Math.min(MAX_SWEEP_MS, Math.round(n)));
  }

  function formatCellCounter(count, completed) {
    const safe = Math.max(0, Math.floor(Number(count) || 0));
    const formatted = safe.toLocaleString("ko-KR");
    return completed ? `${formatted}셀 적용 대기` : `${formatted}셀 미리보기 준비 중`;
  }

  function readCssToken(win, document, name, fallback) {
    try {
      const root = document?.documentElement;
      if (!root || typeof win?.getComputedStyle !== "function") return fallback;
      const val = win.getComputedStyle(root)?.getPropertyValue?.(name)?.trim();
      return val || fallback;
    } catch {
      return fallback;
    }
  }

  function resolvePalette(win, document) {
    return {
      plannedBg: readCssToken(win, document, "--copilot-diff-planned-bg", "rgba(22, 163, 74, 0.16)"),
      plannedBorder: readCssToken(win, document, "--copilot-diff-planned-border", "rgba(22, 163, 74, 0.65)"),
      warningBg: readCssToken(win, document, "--copilot-diff-warning-bg", "rgba(217, 119, 6, 0.2)"),
      warningBorder: readCssToken(win, document, "--copilot-diff-warning-border", "rgba(217, 119, 6, 0.78)"),
      deletedBg: readCssToken(win, document, "--copilot-diff-deleted-bg", "rgba(220, 38, 38, 0.18)"),
      deletedBorder: readCssToken(win, document, "--copilot-diff-deleted-border", "rgba(220, 38, 38, 0.72)"),
      sweepBg: readCssToken(win, document, "--copilot-sweep-band-bg", "rgba(109, 40, 217, 0.14)"),
      sweepEdge: readCssToken(win, document, "--copilot-sweep-band-edge", "rgba(109, 40, 217, 0.62)"),
      pillBg: readCssToken(win, document, "--copilot-popover", "#ffffff"),
      pillBorder: readCssToken(win, document, "--copilot-border", "#d4d4d8"),
      pillFg: readCssToken(win, document, "--copilot-foreground", "#18181b"),
    };
  }

  function toneColors(palette, tone) {
    if (tone === "warning") return { fill: palette.warningBg, stroke: palette.warningBorder };
    if (tone === "deleted") return { fill: palette.deletedBg, stroke: palette.deletedBorder };
    return { fill: palette.plannedBg, stroke: palette.plannedBorder };
  }

  function createViewportSweep({
    document,
    win = host,
    now,
    scheduler,
    isReducedMotion,
    getSheetController,
  } = {}) {
    const clock = now || (() => (win?.performance?.now ? win.performance.now() : Date.now()));
    const frames = scheduler || {
      requestAnimationFrame: (fn) => (typeof win?.requestAnimationFrame === "function" ? win.requestAnimationFrame(fn) : (win?.setTimeout || setTimeout)(fn, 16)),
      cancelAnimationFrame: (id) => (typeof win?.cancelAnimationFrame === "function" ? win.cancelAnimationFrame(id) : (win?.clearTimeout || clearTimeout)(id)),
    };
    const reducedMotion = () => {
      if (typeof isReducedMotion === "function") return Boolean(isReducedMotion());
      return Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    };

    let activeRafId = null;
    let activeRunSeq = 0;
    let activeDocBand = null;
    let activeOverlay = null;
    let activeCancelResolve = null;

    function cancelFrame() {
      if (activeRafId === null) return;
      const id = activeRafId;
      activeRafId = null;
      frames.cancelAnimationFrame(id);
    }

    function removeDocBand() {
      if (!activeDocBand) return;
      activeDocBand.remove?.();
      activeDocBand = null;
    }

    function cancel() {
      activeRunSeq += 1;
      cancelFrame();
      removeDocBand();
      const resolveCancelled = activeCancelResolve;
      activeCancelResolve = null;
      if (typeof resolveCancelled === "function") resolveCancelled();
    }

    function clear() {
      cancel();
      const overlay = activeOverlay || getSheetController?.()?.getCanvasOverlay?.();
      overlay?.setPersistentDraw?.(null);
      overlay?.clear?.();
      activeOverlay = null;
    }

    function drawCounterPill(ctx, metrics, palette, label) {
      if (!label || !ctx || typeof ctx.fillText !== "function") return;
      const padX = 10;
      const pillH = 22;
      const font = "600 11px sans-serif";
      ctx.save?.();
      ctx.font = font;
      const measured = typeof ctx.measureText === "function" ? Number(ctx.measureText(label)?.width) || (label.length * 7) : (label.length * 7);
      const pillW = Math.min(Math.max(80, Math.ceil(measured + padX * 2)), Math.max(80, metrics.width - metrics.contentLeft - 16));
      const x = Math.max(metrics.contentLeft + 8, metrics.width - pillW - 12);
      const y = metrics.contentTop + 8;
      ctx.fillStyle = palette.pillBg;
      ctx.fillRect?.(x, y, pillW, pillH);
      ctx.strokeStyle = palette.pillBorder;
      ctx.lineWidth = 1;
      ctx.strokeRect?.(x + 0.5, y + 0.5, pillW - 1, pillH - 1);
      ctx.fillStyle = palette.pillFg;
      ctx.textBaseline = "middle";
      ctx.fillText(label, x + padX, y + pillH / 2);
      ctx.restore?.();
    }

    function collectVisibleCellsForOverlay(shadowPatch, range) {
      if (!shadowPatch || !range) return [];
      const r0 = Math.max(1, Number(range.r0) || 1);
      const r1 = Math.max(r0, Number(range.r1) || r0);
      const c0 = Math.max(1, Number(range.c0) || 1);
      const c1 = Math.max(c0, Number(range.c1) || c0);
      if (typeof shadowPatch.getVisibleCells === "function") {
        const list = shadowPatch.getVisibleCells(r0, r1, c0, c1, range.frozenRows || 0, range.frozenCols || 0);
        return Array.isArray(list) ? list.slice(0, MAX_VISIBLE_DRAW_CELLS) : [];
      }
      if (Array.isArray(shadowPatch.cells)) {
        const out = [];
        for (let i = 0; i < shadowPatch.cells.length && out.length < MAX_VISIBLE_DRAW_CELLS; i += 1) {
          const item = shadowPatch.cells[i];
          if (!item) continue;
          const inRows = (item.row >= r0 && item.row <= r1) || (range.frozenRows > 0 && item.row <= range.frozenRows);
          const inCols = (item.col >= c0 && item.col <= c1) || (range.frozenCols > 0 && item.col <= range.frozenCols);
          if (inRows && inCols) out.push(item);
        }
        return out;
      }
      return [];
    }

    function renderSheetFrameOnCtx(ctx, metrics, overlay, shadowPatch, palette, eased, completed) {
      if (!ctx || !metrics) return { visibleCount: 0, drawnCount: 0, counterText: "" };
      const range = overlay.getVisibleRowRange?.();
      const visibleCells = collectVisibleCellsForOverlay(shadowPatch, range);
      const totalChanged = Number(shadowPatch?.totalChanged) || visibleCells.length;
      const counterText = totalChanged > 0 ? formatCellCounter(totalChanged, completed) : "";
      const contentLeft = Number(metrics.contentLeft) || 0;
      const contentTop = Number(metrics.contentTop) || 0;
      const contentW = Math.max(0, (Number(metrics.width) || 0) - contentLeft);
      const contentH = Math.max(0, (Number(metrics.height) || 0) - contentTop);
      if (contentW <= 0 || contentH <= 0) {
        return { visibleCount: visibleCells.length, drawnCount: 0, counterText };
      }

      let drawnCount = 0;
      ctx.save?.();
      if (typeof ctx.beginPath === "function" && typeof ctx.rect === "function" && typeof ctx.clip === "function") {
        ctx.beginPath();
        ctx.rect(contentLeft, contentTop, contentW, contentH);
        ctx.clip();
      }

      const sweepY = contentTop + eased * contentH;
      let bandLeft = Infinity;
      let bandRight = -Infinity;

      for (let i = 0; i < visibleCells.length; i += 1) {
        const cell = visibleCells[i];
        const rect = overlay.getCellRect?.(cell.row, cell.col);
        if (!rect || rect.visible === false || rect.width <= 0 || rect.height <= 0) continue;
        bandLeft = Math.min(bandLeft, rect.x);
        bandRight = Math.max(bandRight, rect.x + rect.width);
        if (!completed && rect.y > sweepY) continue;
        const colors = toneColors(palette, cell.tone);
        ctx.fillStyle = colors.fill;
        ctx.fillRect?.(rect.x, rect.y, rect.width, rect.height);
        ctx.strokeStyle = colors.stroke;
        ctx.lineWidth = 1;
        ctx.strokeRect?.(rect.x + 0.5, rect.y + 0.5, Math.max(0, rect.width - 1), Math.max(0, rect.height - 1));
        drawnCount += 1;
      }

      if (!completed && eased < 1) {
        const left = Number.isFinite(bandLeft) ? Math.max(contentLeft, bandLeft) : contentLeft;
        const right = Number.isFinite(bandRight) ? Math.min(contentLeft + contentW, bandRight) : (contentLeft + contentW);
        const width = Math.max(0, right - left);
        if (width > 0) {
          const bandTop = Math.max(contentTop, sweepY - SWEEP_BAND_HEIGHT);
          const bandH = Math.max(0, sweepY - bandTop);
          if (bandH > 0) {
            ctx.fillStyle = palette.sweepBg;
            ctx.fillRect?.(left, bandTop, width, bandH);
          }
          ctx.fillStyle = palette.sweepEdge;
          ctx.fillRect?.(left, Math.max(contentTop, sweepY - 2), width, 2);
        }
      }

      if (counterText) drawCounterPill(ctx, metrics, palette, counterText);
      ctx.restore?.();
      return { visibleCount: visibleCells.length, drawnCount, counterText };
    }

    function paintSheetFrame(overlay, shadowPatch, palette, eased, completed) {
      let summary = null;
      const fallbackTotal = Number(shadowPatch?.totalChanged) || 0;
      overlay.requestDraw((ctx, metrics, liveApi) => {
        summary = renderSheetFrameOnCtx(ctx, metrics, liveApi || overlay, shadowPatch, palette, eased, completed);
      });
      if (summary) return summary;
      const range = overlay.getVisibleRowRange?.();
      const visibleCells = collectVisibleCellsForOverlay(shadowPatch, range);
      const totalChanged = fallbackTotal || visibleCells.length;
      return {
        visibleCount: visibleCells.length,
        drawnCount: 0,
        counterText: totalChanged > 0 ? formatCellCounter(totalChanged, completed) : "",
      };
    }

    function drawStaticSheetShadow(shadowPatch, options = {}) {
      const overlay = options.overlay || getSheetController?.()?.getCanvasOverlay?.();
      if (!overlay) return false;
      activeOverlay = overlay;
      const palette = resolvePalette(win, document);
      if (options.ctx && options.metrics) {
        renderSheetFrameOnCtx(options.ctx, options.metrics, overlay, shadowPatch, palette, 1, true);
        return true;
      }
      if (typeof overlay.requestDraw !== "function") return false;
      paintSheetFrame(overlay, shadowPatch, palette, 1, true);
      return true;
    }

    function runSheetSweep(shadowPatch, options = {}) {
      cancel();
      const overlay = options.overlay || getSheetController?.()?.getCanvasOverlay?.();
      const durationMs = clampDurationMs(options.durationMs);
      const totalChanged = Math.max(0, Math.floor(Number(shadowPatch?.totalChanged) || 0));
      if (!overlay || typeof overlay.requestDraw !== "function") {
        return Promise.resolve({
          completed: true,
          skippedAnimation: true,
          durationMs: 0,
          frames: 0,
          totalChanged,
          counterText: totalChanged > 0 ? formatCellCounter(totalChanged, true) : "",
        });
      }
      activeOverlay = overlay;
      const palette = resolvePalette(win, document);

      // WCAG 2.3.1 & prefers-reduced-motion: skip sweep motion and immediately snap to static borders.
      if (reducedMotion() || options.reducedMotion === true) {
        const res = paintSheetFrame(overlay, shadowPatch, palette, 1, true);
        options.onProgress?.({ progress: 1, eased: 1, completed: true, counterText: res.counterText });
        return Promise.resolve({
          completed: true,
          skippedAnimation: true,
          durationMs: 0,
          frames: 1,
          visibleCount: res.visibleCount,
          totalChanged,
          counterText: res.counterText,
        });
      }

      const runSeq = ++activeRunSeq;
      const startMs = clock();
      let frameCount = 0;

      return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          if (activeCancelResolve === onCancel) activeCancelResolve = null;
          resolve(value);
        };
        const onCancel = () => {
          finish({ completed: false, cancelled: true, skippedAnimation: false, durationMs, frames: frameCount, totalChanged });
        };
        activeCancelResolve = onCancel;
        const step = () => {
          activeRafId = null;
          if (runSeq !== activeRunSeq) {
            onCancel();
            return;
          }
          const elapsed = Math.max(0, clock() - startMs);
          const progress = Math.min(1, elapsed / durationMs);
          const eased = cubicEaseOut(progress);
          const completed = progress >= 1;
          frameCount += 1;
          const res = paintSheetFrame(overlay, shadowPatch, palette, eased, completed);
          options.onProgress?.({ progress, eased, completed, counterText: res.counterText });
          if (completed) {
            finish({
              completed: true,
              skippedAnimation: false,
              durationMs,
              frames: frameCount,
              visibleCount: res.visibleCount,
              totalChanged,
              counterText: res.counterText,
            });
            return;
          }
          activeRafId = frames.requestAnimationFrame(step);
        };
        activeRafId = frames.requestAnimationFrame(step);
      });
    }

    function runDocSweep(container, bounds, options = {}) {
      cancel();
      const durationMs = clampDurationMs(options.durationMs);
      if (!container || !document || typeof document.createElement !== "function") {
        return Promise.resolve({ completed: true, skippedAnimation: true, durationMs: 0, frames: 0 });
      }
      if (reducedMotion() || options.reducedMotion === true) {
        return Promise.resolve({ completed: true, skippedAnimation: true, durationMs: 0, frames: 0 });
      }
      const top = Math.max(0, Number(bounds?.top) || 0);
      const height = Math.max(SWEEP_BAND_HEIGHT, Number(bounds?.height) || 240);
      const left = Math.max(0, Number(bounds?.left) || 0);
      const width = Math.max(0, Number(bounds?.width) || Number(container.clientWidth) || 640);

      const band = document.createElement("div");
      band.className = "eo-copilot-doc-sweep-band eo-copilot-transient";
      band.setAttribute("aria-hidden", "true");
      band.style.setProperty("left", `${left}px`);
      band.style.setProperty("top", `${top}px`);
      band.style.setProperty("width", `${width}px`);
      band.style.setProperty("transform", "translateY(0px)");
      band.style.setProperty("opacity", "1");
      container.appendChild(band);
      activeDocBand = band;

      const runSeq = ++activeRunSeq;
      const startMs = clock();
      let frameCount = 0;

      return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          if (activeCancelResolve === onCancel) activeCancelResolve = null;
          resolve(value);
        };
        const onCancel = () => {
          removeDocBand();
          finish({ completed: false, cancelled: true, skippedAnimation: false, durationMs, frames: frameCount });
        };
        activeCancelResolve = onCancel;
        const step = () => {
          activeRafId = null;
          if (runSeq !== activeRunSeq) {
            onCancel();
            return;
          }
          const elapsed = Math.max(0, clock() - startMs);
          const progress = Math.min(1, elapsed / durationMs);
          const eased = cubicEaseOut(progress);
          const dy = Math.round(eased * Math.max(0, height - SWEEP_BAND_HEIGHT));
          const opacity = progress >= 0.8 ? Math.max(0, (1 - progress) / 0.2) : 1;
          band.style.setProperty("transform", `translateY(${dy}px)`);
          band.style.setProperty("opacity", opacity.toFixed(3));
          frameCount += 1;
          if (progress >= 1) {
            removeDocBand();
            finish({ completed: true, skippedAnimation: false, durationMs, frames: frameCount });
            return;
          }
          activeRafId = frames.requestAnimationFrame(step);
        };
        activeRafId = frames.requestAnimationFrame(step);
      });
    }

    return {
      runSheetSweep,
      drawStaticSheetShadow,
      runDocSweep,
      cancel,
      clear,
      isActive: () => activeRafId !== null,
    };
  }

  host.__CONSORSOFFICE_COPILOT_SWEEP__ = Object.freeze({
    createViewportSweep,
    DEFAULT_SWEEP_MS,
    MIN_SWEEP_MS,
    MAX_SWEEP_MS,
    cubicEaseOut,
    formatCellCounter,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
