// ConsorsOffice 코파일럿 오버레이 포인터·가상 캐럿·선택 영역 강조 및 cubic ease-out rAF 보간기 (PD-268).

(function (host) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const ACTOR = "copilot";
  const LABEL = "코파일럿";
  // ConsorsOffice 고유 포인터 기하: 원점 (0,0) 촉, 14x18 비대칭 꼬리 화살표, 반지름 14 누름 고리
  const POINTER_WIDTH = 14;
  const POINTER_HEIGHT = 18;
  const ARROW_POINTS = "0,0 0,16 4,12 7,17 9,16 6,11 12,9";
  const LABEL_PADDING_X = 6;
  const LABEL_PADDING_Y = 3;
  const INACTIVE_ALPHA = 0.35;
  const DOWN_RING_RADIUS = 14;
  const EXIT_DURATION_MS = 220;
  const EXIT_LIFT_PX = 6;
  const TARGET_THROTTLE_MS = 60;
  const STATUS_LABELS = Object.freeze({
    reading: "읽는 중",
    editing: "고치는 중",
    reviewing: "검토 중",
    conflict_review: "충돌 검토",
  });

  const cubicEaseOut = (t) => 1 - (1 - t) ** 3;

  /** 뷰포트 안에서 포인터가 서는 clamped 좌표와 화면 밖 이탈 여부를 계산한다. */
  function clampPointer(x, y, width, height) {
    const maxX = Math.max(0, width - POINTER_WIDTH);
    const maxY = Math.max(0, height - POINTER_HEIGHT);
    const isOutOfBounds = x < 0 || x > maxX || y < 0 || y > maxY;
    return {
      x: Math.min(Math.max(x, 0), maxX),
      y: Math.min(Math.max(y, 0), maxY),
      isOutOfBounds,
    };
  }

  /** 단일 활성 rAF 트윈 스케줄러. 새 트윈이 시작되거나 취소되면 이전 프레임을 즉시 정리한다. */
  function createTweenRunner({ scheduler, now }) {
    let rafId = null;
    let active = null;

    const clearFrame = () => {
      if (rafId !== null) {
        scheduler.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = () => {
      rafId = null;
      const job = active;
      if (!job) return;
      const curNow = now();
      const elapsed = Math.max(0, curNow - job.startMs);
      const progress = Math.min(1, elapsed / job.duration);
      let alive = false;
      try {
        alive = Boolean(job.step(progress, curNow - job.prevMs));
      } catch (err) {
        if (active === job) { active = null; job.onAbort?.(err); }
        return;
      }
      if (active !== job) return;
      job.prevMs = curNow;
      if (!alive || progress >= 1) {
        active = null;
        job.onFinish?.();
        return;
      }
      rafId = scheduler.requestAnimationFrame(tick);
    };

    return {
      isRunning: () => active !== null,
      cancel() {
        clearFrame();
        const dropped = active;
        active = null;
        dropped?.onCancel?.();
      },
      start(duration, step, { onFinish, onCancel, onAbort } = {}) {
        this.cancel();
        const t0 = now();
        const job = { duration, startMs: t0, prevMs: t0, step, onFinish, onCancel, onAbort };
        active = job;
        let cont = false;
        try {
          cont = Boolean(step(0, 0));
        } catch (err) {
          if (active === job) { active = null; onAbort?.(err); }
          return;
        }
        if (active !== job) return;
        if (!cont || duration <= 0) {
          active = null;
          onFinish?.();
          return;
        }
        rafId = scheduler.requestAnimationFrame(tick);
      },
    };
  }

  function svgElement(document, tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
    return el;
  }

  function createCopilotCursor({ document, win = host, now, scheduler, label = LABEL } = {}) {
    const clock = now || (() => (win.performance?.now ? win.performance.now() : Date.now()));
    const frames = scheduler || {
      requestAnimationFrame: (fn) => (win.requestAnimationFrame ? win.requestAnimationFrame(fn) : win.setTimeout(fn, 16)),
      cancelAnimationFrame: (id) => (win.cancelAnimationFrame ? win.cancelAnimationFrame(id) : win.clearTimeout(id)),
    };
    const runner = createTweenRunner({ scheduler: frames, now: clock });
    const scheduleTimer = (fn, ms) => (
      typeof scheduler?.setTimeout === "function"
        ? scheduler.setTimeout(fn, ms)
        : (win?.setTimeout || globalThis.setTimeout)(fn, ms)
    );
    const cancelTimer = (id) => (
      typeof scheduler?.clearTimeout === "function"
        ? scheduler.clearTimeout(id)
        : (win?.clearTimeout || globalThis.clearTimeout)(id)
    );

    const layer = document.createElement("div");
    layer.id = "eo-copilot-cursor-layer";
    layer.className = "eo-copilot-cursor-layer eo-copilot-transient";
    layer.setAttribute("aria-hidden", "true");
    layer.dataset.presenceActor = ACTOR;
    layer.dataset.presenceState = "idle";
    layer.hidden = true;
    const selectionLayer = document.createElement("div");
    selectionLayer.className = "eo-copilot-selection-layer";
    const caret = document.createElement("div");
    caret.className = "eo-copilot-text-caret";
    caret.hidden = true;
    const pointer = document.createElement("div");
    pointer.className = "eo-copilot-pointer";
    pointer.dataset.presenceActor = ACTOR;
    pointer.dataset.presenceState = "idle";
    const arrow = svgElement(document, "svg", { width: POINTER_WIDTH, height: POINTER_HEIGHT, viewBox: `0 0 ${POINTER_WIDTH} ${POINTER_HEIGHT}`, "aria-hidden": "true" });
    arrow.setAttribute("class", "eo-copilot-arrow");
    arrow.appendChild(svgElement(document, "polygon", { class: "eo-copilot-arrow-outline", points: ARROW_POINTS }));
    arrow.appendChild(svgElement(document, "polygon", { class: "eo-copilot-arrow-body", points: ARROW_POINTS }));
    const ring = svgElement(document, "svg", { width: DOWN_RING_RADIUS * 2, height: DOWN_RING_RADIUS * 2, viewBox: `${-DOWN_RING_RADIUS} ${-DOWN_RING_RADIUS} ${DOWN_RING_RADIUS * 2} ${DOWN_RING_RADIUS * 2}`, "aria-hidden": "true" });
    ring.setAttribute("class", "eo-copilot-ring");
    ring.appendChild(svgElement(document, "circle", { class: "eo-copilot-ring-outline", cx: 0, cy: 0, r: DOWN_RING_RADIUS }));
    ring.appendChild(svgElement(document, "circle", { class: "eo-copilot-ring-body", cx: 0, cy: 0, r: DOWN_RING_RADIUS }));
    ring.setAttribute("hidden", "");
    const tag = document.createElement("div");
    tag.className = "eo-copilot-tag";
    const name = document.createElement("span");
    name.className = "eo-copilot-label";
    name.textContent = label;
    const statusBadge = document.createElement("span");
    statusBadge.className = "eo-copilot-status";
    statusBadge.textContent = "";
    statusBadge.hidden = true;
    tag.appendChild(name);
    tag.appendChild(statusBadge);
    for (const part of [ring, arrow, tag]) pointer.appendChild(part);
    for (const part of [selectionLayer, caret, pointer]) layer.appendChild(part);

    let position = { x: 0, y: 0 };
    let installed = false;
    let logicallyVisible = false;
    let hiddenByPref = false;
    let status = null;
    let popoverOpen = false;
    let reviewLayer = null;
    let reviewPopoverOpen = false;
    let topLayerObserver = null;
    let lastIngestMs = -Infinity;
    let pendingIngest = null;
    let ingestTimerId = null;

    function clearPendingIngest() {
      if (ingestTimerId !== null) {
        cancelTimer(ingestTimerId);
        ingestTimerId = null;
      }
      pendingIngest = null;
    }

    function canUsePopoverOn(el) {
      return Boolean(el && typeof el.showPopover === "function" && typeof el.hidePopover === "function");
    }

    function showTopLayer() {
      if (!canUsePopoverOn(layer)) return;
      try {
        if (!layer.hasAttribute("popover")) layer.setAttribute("popover", "manual");
        layer.showPopover();
        popoverOpen = true;
      } catch {
        popoverOpen = false;
        layer.removeAttribute?.("popover");
      }
    }

    function hideTopLayer() {
      if (!popoverOpen) return;
      popoverOpen = false;
      try {
        layer.hidePopover?.();
      } catch {
        /* 이미 닫혀 있다 */
      }
    }

    function showReviewTopLayer() {
      if (!reviewLayer || !canUsePopoverOn(reviewLayer)) return;
      try {
        if (!reviewLayer.hasAttribute("popover")) reviewLayer.setAttribute("popover", "manual");
        reviewLayer.showPopover();
        reviewPopoverOpen = true;
      } catch {
        reviewPopoverOpen = false;
        reviewLayer.removeAttribute?.("popover");
      }
    }

    function hideReviewTopLayer() {
      if (!reviewPopoverOpen || !reviewLayer) return;
      reviewPopoverOpen = false;
      try {
        reviewLayer.hidePopover?.();
      } catch {
        /* 이미 닫혀 있다 */
      }
    }

    // 새 대화상자·팝오버가 top layer에 올라오면 커서 레이어와 리뷰 레이어를 함께 다시 올려 맨 위에 둔다.
    function raiseTopLayer() {
      if (popoverOpen && !layer.hidden && installed) {
        try {
          layer.hidePopover?.();
          layer.showPopover?.();
          popoverOpen = true;
        } catch {
          popoverOpen = false;
          layer.removeAttribute?.("popover");
        }
      }
      if (reviewPopoverOpen && reviewLayer && !reviewLayer.hidden) {
        try {
          reviewLayer.hidePopover?.();
          reviewLayer.showPopover?.();
          reviewPopoverOpen = true;
        } catch {
          reviewPopoverOpen = false;
          reviewLayer.removeAttribute?.("popover");
        }
      }
    }

    function isOwnOverlayTarget(target) {
      if (!target) return false;
      if (target === layer || layer.contains?.(target)) return true;
      if (reviewLayer && (target === reviewLayer || reviewLayer.contains?.(target))) return true;
      return false;
    }

    function onTopLayerChange(event) {
      if (isOwnOverlayTarget(event?.target)) return;
      raiseTopLayer();
    }

    function stopTopLayerWatch() {
      topLayerObserver?.disconnect?.();
      topLayerObserver = null;
      document.removeEventListener?.("toggle", onTopLayerChange, true);
    }

    function watchTopLayer() {
      if (topLayerObserver) return;
      document.addEventListener?.("toggle", onTopLayerChange, true);
      const MutationObserverCtor = host.MutationObserver || globalThis.MutationObserver;
      if (typeof MutationObserverCtor !== "function" || !document.documentElement) return;
      topLayerObserver = new MutationObserverCtor((records) => {
        if (!popoverOpen && !reviewPopoverOpen) return;
        for (const record of records) {
          const target = record?.target;
          if (!target || isOwnOverlayTarget(target)) continue;
          if (record.type !== "attributes") continue;
          if (record.attributeName === "open" && target.tagName === "DIALOG") return raiseTopLayer();
          if (record.attributeName === "popover") return raiseTopLayer();
          if (record.attributeName === "hidden" && target.hasAttribute?.("popover")) return raiseTopLayer();
        }
      });
      topLayerObserver.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["open", "popover", "hidden"] });
    }

    function ensureReviewLayer() {
      if (reviewLayer && reviewLayer.parentNode) {
        if (!reviewPopoverOpen && !reviewLayer.hidden) showReviewTopLayer();
        return reviewLayer;
      }
      const existing = document.getElementById?.("eo-copilot-review-bar-layer");
      if (existing) {
        reviewLayer = existing;
      } else {
        reviewLayer = document.createElement("div");
        reviewLayer.id = "eo-copilot-review-bar-layer";
        reviewLayer.className = "eo-copilot-review-bar-layer";
        reviewLayer.style.setProperty("pointer-events", "none");
        (document.body || document.documentElement).appendChild(reviewLayer);
      }
      reviewLayer.removeAttribute?.("aria-hidden");
      watchTopLayer();
      showReviewTopLayer();
      return reviewLayer;
    }

    function viewport() {
      const root = document.documentElement;
      return {
        width: Number(win.innerWidth) || root?.clientWidth || 1280,
        height: Number(win.innerHeight) || root?.clientHeight || 800,
      };
    }

    function syncStatusVisibility(isOutOfBounds) {
      const statusText = status && Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status] : "";
      statusBadge.textContent = statusText;
      statusBadge.hidden = isOutOfBounds || !statusText;
    }

    function render() {
      const { width, height } = viewport();
      const placed = clampPointer(position.x, position.y, width, height);
      pointer.style.setProperty("transform", `translate(${placed.x}px, ${placed.y}px)`);
      pointer.classList.toggle("is-off", placed.isOutOfBounds);
      name.hidden = placed.isOutOfBounds;
      syncStatusVisibility(placed.isOutOfBounds);
    }

    function install() {
      if (installed) return;
      installed = true;
      (document.body || document.documentElement).appendChild(layer);
      watchTopLayer();
    }

    function setPosition(x, y) {
      position = { x, y };
      render();
    }

    function setStatus(nextStatus) {
      const key = typeof nextStatus === "string" ? nextStatus.trim() : "";
      status = Object.hasOwn(STATUS_LABELS, key) ? key : null;
      const attr = status || "idle";
      layer.dataset.presenceState = attr;
      pointer.dataset.presenceState = attr;
      syncStatusVisibility(pointer.classList.contains("is-off"));
    }

    function clearExitStyles() {
      layer.classList.remove("is-exiting");
      layer.style.removeProperty("opacity");
    }

    function hideNow() {
      runner.cancel();
      clearPendingIngest();
      clearExitStyles();
      logicallyVisible = false;
      status = null;
      hideTopLayer();
      layer.hidden = true;
      layer.dataset.presenceState = "idle";
      pointer.dataset.presenceState = "idle";
      syncStatusVisibility(false);
      selectionLayer.replaceChildren();
      caret.hidden = true;
      ring.setAttribute("hidden", "");
    }

    function destroyNow() {
      runner.cancel();
      clearPendingIngest();
      clearExitStyles();
      logicallyVisible = false;
      status = null;
      hideTopLayer();
      hideReviewTopLayer();
      stopTopLayerWatch();
      layer.dataset.presenceState = "idle";
      pointer.dataset.presenceState = "idle";
      syncStatusVisibility(false);
      layer.remove();
      reviewLayer?.remove?.();
      reviewLayer = null;
      installed = false;
    }

    function setHiddenByPref(hidden) {
      const next = Boolean(hidden);
      if (next === hiddenByPref) return;
      hiddenByPref = next;
      if (hiddenByPref) {
        runner.cancel();
        clearPendingIngest();
        layer.dataset.hiddenByPref = "true";
        hideTopLayer();
        layer.hidden = true;
        selectionLayer.replaceChildren();
        caret.hidden = true;
        ring.setAttribute("hidden", "");
      } else {
        delete layer.dataset.hiddenByPref;
        if (logicallyVisible && installed) {
          layer.hidden = false;
          showTopLayer();
          render();
        }
      }
    }

    function dispatchIngestTarget(x, y, meta) {
      if (meta && meta.status !== undefined) setStatus(meta.status);
      if (hiddenByPref) {
        position = { x, y };
        return Promise.resolve(true);
      }
      const duration = meta?.reducedMotion
        ? 0
        : (Number.isFinite(meta?.duration) ? Math.max(0, Number(meta.duration)) : TARGET_THROTTLE_MS * 2);
      return moveToPosition(x, y, { duration });
    }

    function moveToPosition(x, y, { duration } = {}) {
      const from = { ...position };
      const distance = Math.hypot(x - from.x, y - from.y);
      const total = duration ?? Math.min(620, Math.max(160, 120 + distance * 0.8));
      if (hiddenByPref || total <= 0 || distance === 0) {
        runner.cancel();
        position = { x, y };
        if (!hiddenByPref) render();
        return Promise.resolve(true);
      }
      return animateTween(total, (eased) => setPosition(from.x + (x - from.x) * eased, from.y + (y - from.y) * eased));
    }

    function animateTween(duration, step) {
      return new Promise((resolve, reject) => {
        runner.start(duration, (progress) => {
          step(cubicEaseOut(progress));
          return progress < 1;
        }, {
          onFinish: () => resolve(true),
          onCancel: () => resolve(false),
          onAbort: (err) => reject(err),
        });
      });
    }

    function ingestTarget(x, y, meta = {}) {
      const nx = Number(x);
      const ny = Number(y);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;
      const nowMs = clock();
      const elapsed = nowMs - lastIngestMs;
      if (elapsed >= TARGET_THROTTLE_MS) {
        clearPendingIngest();
        lastIngestMs = nowMs;
        void dispatchIngestTarget(nx, ny, meta);
        return true;
      }
      pendingIngest = { x: nx, y: ny, meta };
      if (ingestTimerId === null) {
        const delay = Math.max(1, TARGET_THROTTLE_MS - elapsed);
        ingestTimerId = scheduleTimer(() => {
          ingestTimerId = null;
          const queued = pendingIngest;
          pendingIngest = null;
          if (!queued) return;
          lastIngestMs = clock();
          void dispatchIngestTarget(queued.x, queued.y, queued.meta);
        }, delay);
      }
      return false;
    }

    return {
      get element() { return layer; },
      get position() { return { ...position }; },
      get alpha() { return INACTIVE_ALPHA; },
      get status() { return status; },
      get timing() { return { now: clock, requestAnimationFrame: frames.requestAnimationFrame, cancelAnimationFrame: frames.cancelAnimationFrame }; },
      show() {
        runner.cancel();
        install();
        clearExitStyles();
        logicallyVisible = true;
        if (hiddenByPref) {
          layer.hidden = true;
          hideTopLayer();
          return;
        }
        layer.hidden = false;
        showTopLayer();
        render();
      },
      hide: hideNow,
      destroy: destroyNow,
      setStatus,
      getStatus: () => status,
      setHiddenByPref,
      isHiddenByPref: () => hiddenByPref,
      ingestTarget,
      ensureReviewLayer,
      exit({ duration = EXIT_DURATION_MS, reducedMotion = false } = {}) {
        clearPendingIngest();
        selectionLayer.replaceChildren();
        caret.hidden = true;
        ring.setAttribute("hidden", "");
        if (hiddenByPref || reducedMotion || duration <= 0 || layer.hidden || !installed) {
          hideNow();
          destroyNow();
          return Promise.resolve(true);
        }
        const from = { ...position };
        layer.classList.add("is-exiting");
        layer.dataset.presenceState = "exiting";
        pointer.dataset.presenceState = "exiting";
        return new Promise((resolve) => {
          runner.start(duration, (progress) => {
            const eased = cubicEaseOut(progress);
            layer.style.setProperty("opacity", String(Math.max(0, 1 - eased)));
            setPosition(from.x, from.y - EXIT_LIFT_PX * eased);
            return progress < 1;
          }, {
            onFinish: () => {
              hideNow();
              destroyNow();
              resolve(true);
            },
            onCancel: () => {
              clearExitStyles();
              const attr = status || "idle";
              layer.dataset.presenceState = attr;
              pointer.dataset.presenceState = attr;
              resolve(false);
            },
            onAbort: () => {
              hideNow();
              destroyNow();
              resolve(false);
            },
          });
        });
      },
      place(x, y) {
        position = { x, y };
        if (!hiddenByPref) render();
      },
      moveTo: moveToPosition,
      animate: animateTween,
      interrupt() {
        clearPendingIngest();
        runner.cancel();
      },
      press(down) {
        if (hiddenByPref) {
          ring.setAttribute("hidden", "");
          return;
        }
        if (down) ring.removeAttribute("hidden");
        else ring.setAttribute("hidden", "");
      },
      setSelection(rects) {
        if (hiddenByPref || !Array.isArray(rects) || rects.length === 0) {
          selectionLayer.replaceChildren();
          return;
        }
        const boxes = [];
        for (const r of rects) {
          if (!(r && r.width > 0 && r.height > 0)) continue;
          const el = document.createElement("div");
          el.className = "eo-copilot-selection";
          el.style.setProperty("left", `${r.left}px`);
          el.style.setProperty("top", `${r.top}px`);
          el.style.setProperty("width", `${r.width}px`);
          el.style.setProperty("height", `${r.height}px`);
          boxes.push(el);
        }
        selectionLayer.replaceChildren(...boxes);
      },
      setCaret(rect) {
        if (hiddenByPref || !rect) {
          caret.hidden = true;
          return;
        }
        caret.hidden = false;
        caret.style.setProperty("left", `${rect.left}px`);
        caret.style.setProperty("top", `${rect.top}px`);
        caret.style.setProperty("height", `${rect.height || 16}px`);
      },
      setIdle(idle) {
        caret.classList.toggle("is-idle", Boolean(idle));
      },
    };
  }

  host.__CONSORSOFFICE_COPILOT_CURSOR__ = Object.freeze({
    ACTOR, LABEL, STATUS_LABELS, EXIT_DURATION_MS, TARGET_THROTTLE_MS, POINTER_WIDTH, POINTER_HEIGHT, ARROW_POINTS, LABEL_PADDING_X, LABEL_PADDING_Y, INACTIVE_ALPHA, DOWN_RING_RADIUS,
    cubicEaseOut, clampPointer, createTweenRunner, createCopilotCursor,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
