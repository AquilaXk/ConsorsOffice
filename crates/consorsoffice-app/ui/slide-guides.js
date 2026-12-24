(function (host) {
  "use strict";

  // 보기 > 눈금자, 눈금선, 안내선 of the slide editor (PD-402). 눈금자 and 눈금선 only draw (a centimetre ruler along the top and
  // left edge of the stage, a centimetre grid over it). 안내선 are lines objects snap to: two lines through the center of the
  // slide when the check box is first ticked (as the presentation program places them), one more by dragging a line with Ctrl
  // held, a line moved by dragging it and dropped off the stage to delete it. They belong to the deck (`guides`, `showGuides` on
  // the first slide like the other deck settings of `slide-ext.js`) and are saved as `p:guideLst` of `ppt/viewProps.xml`
  // (`rich_slide_guides.rs`). The snap itself is `slide-snap.js`: the guides are extra targets of its smart guides.
  // The box of an element in the screen px of the pointer (PD-456).
  const screenRect = (el) => host.__CONSORSOFFICE_ZOOM__?.screenRect(el) ?? el.getBoundingClientRect();
  const MAX_GUIDES = 64;
  const MAX_POS_PT = 4000;
  const PT_PER_CM = 72 / 2.54;
  const round2 = (v) => Math.round(v * 100) / 100;
  // Ruler tick spacing ladder in cm; the first step that leaves at least MIN_TICK_GAP_PX between ticks wins.
  const TICK_STEPS_CM = Object.freeze([0.1, 0.5, 1]);
  const MIN_TICK_GAP_PX = 3.5;

  function niceStep(value) {
    const safe = Number.isFinite(value) && value > 0 ? value : 1;
    const power = 10 ** Math.floor(Math.log10(safe));
    const normalized = safe / power;
    if (normalized <= 1) return power;
    return normalized <= 2 ? 2 * power : normalized <= 5 ? 5 * power : 10 * power;
  }

  function cssVar(doc, name, fallback) {
    try {
      const value = host.getComputedStyle?.(doc.documentElement)?.getPropertyValue?.(name)?.trim();
      return value || fallback;
    } catch {
      return fallback;
    }
  }

  function drawSlideRuler(bar, axis, stage, zoomRatio) {
    const canvas = bar.querySelector(".ruler-canvas");
    if (!canvas || typeof canvas.getContext !== "function") return;
    const width = bar.clientWidth || 0;
    const height = bar.clientHeight || 0;
    if (width <= 0 || height <= 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const ratio = (Number(host.devicePixelRatio) || 1) * (zoomRatio > 0 ? zoomRatio : 1);
    const backingW = Math.max(1, Math.round(width * ratio));
    const backingH = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== backingW) canvas.width = backingW;
    if (canvas.height !== backingH) canvas.height = backingH;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const doc = bar.ownerDocument;
    const tickColor = cssVar(doc, "--ruler-tick", "#555555");
    const textColor = cssVar(doc, "--ruler-text", "#333333");
    const widthCm = axis === "h" ? stage.w / PT_PER_CM : stage.h / PT_PER_CM;
    const pixelsPerCm = (axis === "h" ? width : height) / widthCm;
    const tickStepCm = TICK_STEPS_CM.find((step) => pixelsPerCm * step >= MIN_TICK_GAP_PX) ?? TICK_STEPS_CM[TICK_STEPS_CM.length - 1];
    let labelStepCm = 1;
    if (pixelsPerCm * labelStepCm < 18) labelStepCm = niceStep(18 / pixelsPerCm);
    const labelEvery = Math.max(1, Math.round(labelStepCm / tickStepCm));
    const midEvery = Math.max(1, Math.round(labelEvery / 2));
    const longLen = 9;
    const midLen = 5;
    const shortLen = 3;
    const thickness = axis === "h" ? height : width;
    const lengthLimit = axis === "h" ? width : height;
    // 0 sits at the centre of the slide, with the same distance either side (16 … 0 … 16).
    const centrePx = lengthLimit / 2;
    const halfCm = widthCm / 2;
    const steps = Math.max(0, Math.floor(halfCm / tickStepCm + 1e-9));
    ctx.font = "bold 8px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = axis === "h" ? "top" : "middle";
    for (let index = -steps; index <= steps; index += 1) {
      const cm = index * tickStepCm;
      const pos = centrePx + cm * pixelsPerCm;
      if (pos < -1 || pos > lengthLimit + 1) continue;
      const isZero = Math.abs(cm) < 1e-9;
      const isLabel = isZero || Math.abs(Math.round(cm / labelStepCm) * labelStepCm - cm) < 1e-6;
      const isMid = !isLabel && Math.abs(Math.round((Math.abs(cm) / tickStepCm) / 1) % midEvery) === 0;
      const len = isLabel ? longLen : isMid ? midLen : shortLen;
      if (isLabel) {
        const text = String(Math.round(Math.abs(cm) * 10) / 10);
        const textW = ctx.measureText(text).width;
        if (pos - textW / 2 >= 1 && pos + textW / 2 <= lengthLimit - 1) {
          ctx.fillStyle = textColor;
          if (axis === "h") {
            ctx.fillText(text, pos, 1);
          } else {
            ctx.save();
            ctx.translate(thickness / 2 - 2, pos);
            ctx.rotate(-Math.PI / 2);
            ctx.fillText(text, 0, 0);
            ctx.restore();
          }
        }
      }
      ctx.fillStyle = tickColor;
      if (axis === "h") ctx.fillRect(pos, height - len, 1, len);
      else ctx.fillRect(width - len, pos, len, 1);
    }
  }

  function currentZoomRatio() {
    const api = host.__CONSORSOFFICE_ZOOM__;
    if (typeof api?.scale === "function") {
      const factor = api.scale();
      if (Number.isFinite(factor) && factor > 0) return factor;
    }
    const zoom = Number.parseFloat(host.document?.querySelector(".canvas-stage")?.style?.zoom || "100");
    return Number.isFinite(zoom) && zoom > 0 ? zoom / 100 : 1;
  }

  // The guides of a deck as the wire and the file keep them: `{ orient: "vert" | "horz", posPt }`, at most 64, within the page cap.
  function normalizeGuides(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const g of raw.slice(0, MAX_GUIDES)) {
      const pos = typeof g?.posPt === "number" ? g.posPt : NaN;
      if ((g?.orient !== "vert" && g?.orient !== "horz") || !Number.isFinite(pos) || Math.abs(pos) > MAX_POS_PT) continue;
      out.push({ orient: g.orient, posPt: Math.round(pos * 8) / 8 });
    }
    return out;
  }

  // The snap targets of the guides: the x of the vertical ones and the y of the horizontal ones.
  const targetsOf = (guides) => ({
    v: guides.filter((g) => g.orient === "vert").map((g) => g.posPt),
    h: guides.filter((g) => g.orient === "horz").map((g) => g.posPt),
  });

  function createSlideGuides(deps, canvas) {
    const { document, slideDeckState: deck, getActiveSlideIndex, getPanels, pushUndoSnapshot, noteActivity } = deps;
    const $ = (id) => document.getElementById(id);
    const state = { ruler: true, grid: false };
    const first = () => deck[0];
    const guides = () => normalizeGuides(first()?.guides);
    const shown = () => first()?.showGuides === true;
    const stageSize = () => canvas.stageSize();

    function writeGuides(next, options = {}) {
      for (const s of deck) {
        s.guides = next.length > 0 ? next : undefined;
        s.showGuides = options.show ?? s.showGuides;
      }
    }

    function setGuides(next, options = {}) {
      if (options.recordUndo !== false) pushUndoSnapshot(false);
      writeGuides(next, options);
      noteActivity?.();
      paint();
    }

    function patchGuideLine(idx, guide, stage) {
      const el = $("slide-guide-layer");
      const line = el?.querySelector?.('.slide-guide[data-guide-idx="' + idx + '"]');
      if (!line || !shown()) {
        paint();
        return;
      }
      if (guide.orient === "vert") line.style.left = round2((guide.posPt / stage.w) * 100) + "%";
      else line.style.top = round2((guide.posPt / stage.h) * 100) + "%";
    }

    function layer() {
      let el = $("slide-guide-layer");
      if (!el) {
        const box = $("slide-stage-box");
        if (!box) return null;
        el = document.createElement("div");
        el.id = "slide-guide-layer";
        el.className = "slide-guide-layer";
        el.setAttribute("aria-hidden", "true");
        box.appendChild(el);
      }
      return el;
    }

    // Draws the rulers outside the stage, and the grid and guides over it.
    function paint() {
      const stage = stageSize();
      const zoomRatio = currentZoomRatio();
      for (const [id, axis] of [["slide-ruler-h", "h"], ["slide-ruler-v", "v"]]) {
        const bar = $(id);
        if (!bar) continue;
        bar.hidden = !state.ruler;
        if (state.ruler) drawSlideRuler(bar, axis, stage, zoomRatio);
      }
      const el = layer();
      if (!el) {
        syncMenu();
        return;
      }
      el.replaceChildren();
      const step = { x: round2(((PT_PER_CM / stage.w) * 100)), y: round2(((PT_PER_CM / stage.h) * 100)) };
      if (state.grid) {
        const grid = document.createElement("div");
        grid.className = "slide-grid";
        grid.style.backgroundSize = step.x + "% " + step.y + "%";
        el.appendChild(grid);
      }
      if (shown()) {
        guides().forEach((g, i) => {
          const line = document.createElement("div");
          line.className = "slide-guide slide-guide-" + (g.orient === "vert" ? "v" : "h");
          line.dataset.guideIdx = String(i);
          if (g.orient === "vert") line.style.left = round2((g.posPt / stage.w) * 100) + "%";
          else line.style.top = round2((g.posPt / stage.h) * 100) + "%";
          el.appendChild(line);
        });
      }
      syncMenu();
    }

    function syncMenu() {
      const flags = { "view-ruler": state.ruler, "view-grid": state.grid, "view-guides": shown() };
      for (const [act, on] of Object.entries(flags)) {
        document.querySelectorAll(`[data-slide-act="${act}"]`).forEach((item) => item.setAttribute("aria-checked", on ? "true" : "false"));
      }
    }

    function toggleGuides() {
      const on = !shown();
      const list = guides();
      const stage = stageSize();
      // The first time, the two center lines appear.
      const next = on && list.length === 0 ? [{ orient: "vert", posPt: round2(stage.w / 2) }, { orient: "horz", posPt: round2(stage.h / 2) }] : list;
      setGuides(next, { show: on });
    }

    // Dragging a guide line: it follows the pointer, Ctrl leaves a copy behind, and a line dropped off the stage is deleted.
    function dragGuide(ev, idx) {
      const box = $("slide-stage-box");
      const rect = box?.getBoundingClientRect ? screenRect(box) : undefined;
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const stage = stageSize();
      const list = guides();
      const start = list[idx];
      if (!start) return;
      const copy = ev.ctrlKey || ev.metaKey || ev.altKey;
      if (copy && list.length >= MAX_GUIDES) return;
      pushUndoSnapshot(false);
      const working = copy ? [...list, { ...start }] : [...list];
      const at = copy ? working.length - 1 : idx;
      const move = (e) => {
        const raw = start.orient === "vert" ? ((Number(e.clientX) - rect.left) / rect.width) * stage.w : ((Number(e.clientY) - rect.top) / rect.height) * stage.h;
        working[at] = { ...start, posPt: Math.round(raw * 8) / 8 };
        writeGuides(working);
        noteActivity?.();
        patchGuideLine(at, working[at], stage);
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        const final = working.filter((g) => inside(g, stage));
        setGuides(final, { recordUndo: false });
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    }

    const inside = (g, stage) => g.posPt >= 0 && g.posPt <= (g.orient === "vert" ? stage.w : stage.h);

    function run(act) {
      if (act === "view-ruler") state.ruler = !state.ruler;
      else if (act === "view-grid") state.grid = !state.grid;
      else if (act === "view-guides") {
        toggleGuides();
        return true;
      } else return false;
      paint();
      return true;
    }

    function bind() {
      $("slide-stage-box")?.addEventListener("mousedown", (ev) => {
        const line = ev.target?.closest?.(".slide-guide");
        if (!line || ev.button !== 0) return;
        dragGuide(ev, Number(line.dataset.guideIdx));
      }, true);
      syncMenu();
      paint();
      const repaint = () => paint();
      if (typeof host.requestAnimationFrame === "function") host.requestAnimationFrame(repaint);
      host.addEventListener?.("resize", repaint);
      host.__CONSORSOFFICE_THEME__?.subscribe?.(repaint);
    }

    const api = { bind, run, closeAll: () => {}, onRender: paint, targets: () => (shown() ? targetsOf(guides()) : { v: [], h: [] }) };
    host.__CONSORSOFFICE_SLIDE_GUIDES__ = api;
    return api;
  }

  host.__CONSORSOFFICE_SLIDE_GUIDES_MATH__ = { normalizeGuides, targetsOf, MAX_GUIDES, MAX_POS_PT };
  host.__CONSORSOFFICE_CREATE_SLIDE_GUIDES__ = createSlideGuides;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
