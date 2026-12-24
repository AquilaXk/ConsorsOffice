// Clean-room slide show timeline animation controller (`W3C Web Animations API`, `ECMA-376-1` §19.5, `PD-394` / `PD-415`):
// partitions timeline steps into click groups and `afterPrevious` / `withPrevious` sub-groups and drives element Web Animations.

(function (host) {
  "use strict";

  // Plays the animations of a slide in the slide show (PD-394). Each click group holds synchronized sub-groups;
  // an initial non-onClick step plays automatically on slide entry, and entrance targets begin hidden.
  const DIRECTED_OFFSET = Object.freeze({
    left: "inset(0 100% 0 0)",
    right: "inset(0 0 0 100%)",
    top: "inset(0 0 100% 0)",
    bottom: "inset(100% 0 0 0)",
  });
  const OPEN = "inset(0 0 0 0)";
  const GROW = 1.5;

  // Partition slide animations into click steps, each holding sequential `afterPrevious` sub-groups of simultaneous effects.
  function clickSteps(anims) {
    const clicks = [];
    for (const a of anims) {
      const joins = clicks.length > 0 && (a.start === "withPrevious" || a.start === "afterPrevious");
      if (!joins) clicks.push([[a]]);
      else if (a.start === "afterPrevious") clicks[clicks.length - 1].push([a]);
      else {
        const lastClick = clicks[clicks.length - 1];
        lastClick[lastClick.length - 1].push(a);
      }
    }
    return clicks;
  }

  const msOf = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(60000, Math.round(n))) : fallback;
  };

  function createShowAnim() {
    const groupApi = () => host.__CONSORSOFFICE_SLIDE_GROUP__;
    let layer = null;
    let slide = null;
    let steps = [];
    let index = 0;
    let running = [];
    let generation = 0;
    let autoPlayMs = 0;

    const cardsOf = (id) => groupApi().leavesOf(slide, id).map((leaf) => layer.querySelector(groupApi().cardSelector(leaf))).filter(Boolean);

    function baseTransform(card) {
      return card.dataset.baseTransform ?? (card.dataset.baseTransform = card.style.transform || "");
    }

    // Motion path coordinates scaled into the show layer's bounding box.
    function pathOffsets(a, rect) {
      const points = host.__CONSORSOFFICE_SLIDE_ANIM_PATH__?.sample(a.path) ?? [];
      if (points.length === 0) return [[0, 0]];
      const out = new Array(points.length);
      for (let i = 0; i < points.length; i += 1) {
        out[i] = [points[i][0] * rect.width, points[i][1] * rect.height];
      }
      return out;
    }

    function keyframes(card, a) {
      const base = baseTransform(card);
      const entering = a.class === "entrance";
      const pair = (from, to) => (entering ? [from, to] : [to, from]);
      const rect = layer.getBoundingClientRect();
      const cr = card.getBoundingClientRect();
      const away = {
        left: `translateX(${-(cr.right - rect.left)}px)`,
        right: `translateX(${rect.right - cr.left}px)`,
        top: `translateY(${-(cr.bottom - rect.top)}px)`,
        bottom: `translateY(${rect.bottom - cr.top}px)`,
      }[a.direction] || "";
      switch (a.effect) {
        case "appear":
          return pair({ visibility: "hidden" }, { visibility: "visible" });
        case "fade":
          return pair({ opacity: 0, visibility: "visible" }, { opacity: 1, visibility: "visible" });
        case "fly":
          return pair({ transform: `${away} ${base}`, visibility: "visible" }, { transform: base, visibility: "visible" });
        case "wipe":
          return pair(
            { clipPath: DIRECTED_OFFSET[a.direction] || DIRECTED_OFFSET.bottom, visibility: "visible" },
            { clipPath: OPEN, visibility: "visible" },
          );
        case "zoom":
          return pair({ transform: `${base} scale(0)`, visibility: "visible" }, { transform: `${base} scale(1)`, visibility: "visible" });
        case "spin":
          return [{ transform: base }, { transform: `${base} rotate(360deg)` }];
        case "motionPath": {
          const pts = pathOffsets(a, rect);
          return pts.map((p, i) => ({
            transform: `${base} translate(${p[0]}px, ${p[1]}px)`,
            offset: pts.length > 1 ? i / (pts.length - 1) : 0,
          }));
        }
        default:
          // The effects of PD-455 (`slide-show-effects.js`); a grow/shrink is the plain scale.
          return host.__CONSORSOFFICE_SLIDE_SHOW_EFFECTS__?.keyframes(a, base, cr) ?? [{ transform: base }, { transform: `${base} scale(${GROW})` }];
      }
    }

    // Immediate terminal state of an animation step (used for instant settle / seek backwards).
    function settle(a) {
      for (const card of cardsOf(a.target)) {
        if (a.class === "entrance") card.style.visibility = "visible";
        else if (a.class === "exit") card.style.visibility = "hidden";
        else if (a.effect === "growShrink") card.style.transform = `${baseTransform(card)} scale(${GROW})`;
        else if (a.effect === "motionPath") {
          const pts = pathOffsets(a, layer.getBoundingClientRect());
          const end = pts[pts.length - 1];
          card.style.transform = `${baseTransform(card)} translate(${end[0]}px, ${end[1]}px)`;
        }
      }
    }

    // Single linear O(A) pass over `slide.anims` to compute entrance visibility without O(A^2) rescans.
    function resetCards() {
      const anims = Array.isArray(slide?.anims) ? slide.anims : [];
      if (anims.length === 0) return;
      const entranceTargets = new Set();
      const allTargets = new Set();
      for (let i = 0; i < anims.length; i += 1) {
        const a = anims[i];
        allTargets.add(a.target);
        if (a.class === "entrance") entranceTargets.add(a.target);
      }
      for (const target of allTargets) {
        const initialVis = entranceTargets.has(target) ? "hidden" : "";
        for (const card of cardsOf(target)) {
          card.style.visibility = initialVis;
          card.style.transform = baseTransform(card);
        }
      }
    }

    function stopRunning() {
      generation += 1;
      for (let i = 0; i < running.length; i += 1) running[i].anim?.cancel?.();
      running = [];
    }

    function settleRecord(rec) {
      if (rec.done) return;
      rec.done = true;
      if (rec.token !== generation) return;
      if (rec.a.class === "exit") rec.card.style.visibility = "hidden";
      settle(rec.a);
    }

    function settleUpTo(count) {
      stopRunning();
      resetCards();
      for (let i = 0; i < count && i < steps.length; i += 1) {
        const click = steps[i];
        for (let j = 0; j < click.length; j += 1) {
          const group = click[j];
          for (let k = 0; k < group.length; k += 1) settle(group[k]);
        }
      }
      index = count;
    }

    function play(click) {
      let start = 0;
      const token = generation;
      for (const group of click) {
        let maxSpan = 0;
        for (const a of group) {
          const durationMs = msOf(a.durationMs, 500);
          const delayMs = msOf(a.delayMs, 0);
          const span = delayMs + durationMs;
          if (span > maxSpan) maxSpan = span;
          if (a.sound) host.__CONSORSOFFICE_SLIDE_PARITY__?.playAnimSound?.(a.sound);
          for (const card of cardsOf(a.target)) {
            if (a.class === "entrance") card.style.visibility = "visible";
            if (typeof card.animate !== "function") {
              settle(a);
              continue;
            }
            const rec = { a, card, anim: null, token, done: false };
            const anim = card.animate(keyframes(card, a), {
              duration: Math.max(1, durationMs),
              delay: start + delayMs,
              fill: "both",
              easing: "ease-in-out",
            });
            rec.anim = anim;
            running.push(rec);
            anim.finished.then(
              () => {
                if (rec.token === generation) settleRecord(rec);
              },
              () => {},
            );
          }
        }
        start += maxSpan;
      }
      return start;
    }

    // Bind object-click interactive trigger sequences without advancing the main click cursor.
    function bindTriggers(triggered) {
      if (triggered.length === 0) return;
      const byTrigger = new Map();
      for (let i = 0; i < triggered.length; i += 1) {
        const a = triggered[i];
        let group = byTrigger.get(a.trigger);
        if (!group) {
          group = [];
          byTrigger.set(a.trigger, group);
        }
        group.push(a);
      }
      for (const [trigger, group] of byTrigger) {
        for (const card of cardsOf(trigger)) {
          card.style.cursor = "pointer";
          card.style.pointerEvents = "auto";
          card.addEventListener("click", (ev) => {
            ev.stopPropagation();
            play([group]);
          });
        }
      }
    }

    function finishRunning() {
      for (let i = 0; i < running.length; i += 1) {
        const rec = running[i];
        if (rec.done) continue;
        try {
          rec.anim?.finish?.();
        } catch {
          // A detached animation finishes at once; its record still settles below.
        }
        settleRecord(rec);
      }
    }

    // 애니메이션 미리 보기 (PD-443): the clicks that are left play one after the other with no click, then `done` is called.
    let previewTimer = null;
    function playAll(done) {
      const step = () => {
        previewTimer = null;
        if (index >= steps.length) return done();
        const ms = play(steps[index]);
        index += 1;
        previewTimer = host.setTimeout(step, ms);
      };
      if (autoPlayMs > 0) {
        const wait = autoPlayMs;
        autoPlayMs = 0;
        previewTimer = host.setTimeout(step, wait);
        return;
      }
      step();
    }

    function stopPreview() {
      if (previewTimer !== null) host.clearTimeout(previewTimer);
      previewTimer = null;
      autoPlayMs = 0;
      stopRunning();
    }

    return {
      playAll,
      stopPreview,
      start(frame, shownSlide, { complete = false } = {}) {
        stopRunning();
        autoPlayMs = 0;
        layer = frame.querySelector(".slide-canvas-layer--static");
        slide = shownSlide;
        const anims = layer && Array.isArray(slide?.anims) ? slide.anims : [];
        const sequence = [];
        const triggered = [];
        for (let i = 0; i < anims.length; i += 1) {
          if (anims[i].trigger) triggered.push(anims[i]);
          else sequence.push(anims[i]);
        }
        steps = clickSteps(sequence);
        index = 0;
        bindTriggers(triggered);
        if (steps.length === 0) {
          if (anims.length > 0) settleUpTo(0);
          return;
        }
        settleUpTo(complete ? steps.length : 0);
        if (!complete && sequence[0].start !== "onClick") {
          autoPlayMs = play(steps[0]);
          index = 1;
        }
      },
      hasStep: () => index < steps.length,
      next() {
        if (index >= steps.length) return false;
        finishRunning();
        play(steps[index]);
        index += 1;
        return true;
      },
      back() {
        if (index <= 0) return false;
        settleUpTo(index - 1);
        return true;
      },
      clickCount: () => steps.length,
      playedCount: () => index,
    };
  }

  host.__CONSORSOFFICE_CREATE_SHOW_ANIM__ = createShowAnim;
  host.__CONSORSOFFICE_SHOW_CLICK_STEPS__ = clickSteps;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
