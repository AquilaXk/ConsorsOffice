(function (host) {
  "use strict";

  // The zoom a window may take and the steps of its zoom buttons. A document, slide or PDF window zooms
  // from 50 to 200 percent by the steps of the shell's status bar; a sheet window from 10 to 400 percent
  // (the range a sheet view of a file may carry, PD-208) by 10 percent per press, the step of the
  // spreadsheet program's zoom buttons.

  const SHEET = { min: 10, max: 400 };
  const BOARD = { min: 25, max: 400, steps: [25, 33, 50, 67, 75, 90, 100, 125, 150, 200, 300, 400] };
  const OTHER = { min: 50, max: 200, steps: [75, 90, 100, 125, 150] };

  const rangeOf = (module) => (module === "SHEET" ? SHEET : module === "BOARD" ? BOARD : OTHER);

  // The zoom `delta` button presses from `current`.
  function step(module, current, delta) {
    const range = rangeOf(module);
    const cur = Math.round(Number(current) || 100);
    if (module === "SHEET") return Math.max(range.min, Math.min(range.max, Math.round(cur / 10) * 10 + delta * 10));
    if (module === "BOARD") {
      if (delta > 0) return range.steps.find((z) => z > cur) ?? range.max;
      if (delta < 0) {
        for (let i = range.steps.length - 1; i >= 0; i -= 1) {
          if (range.steps[i] < cur) return range.steps[i];
        }
        return range.min;
      }
      return Math.max(range.min, Math.min(range.max, cur));
    }
    const at = range.steps.indexOf(cur);
    return range.steps[Math.max(0, Math.min(range.steps.length - 1, (at < 0 ? 2 : at) + delta))];
  }

  // The status bar's slider takes the range of the window and aligns the 100% neutral tick to it.
  function syncSlider(slider, module) {
    const range = rangeOf(module);
    if (!slider) return;
    slider.min = String(range.min);
    slider.max = String(range.max);
    const wrap = slider.parentElement;
    if (wrap && wrap.classList?.contains("stb-zoom-range-wrap")) {
      const ratio = range.max > range.min ? (100 - range.min) / (range.max - range.min) : 0.5;
      wrap.dataset.zoomNeutral = "1";
      wrap.style?.setProperty?.("--stb-zoom-neutral-ratio", ratio.toFixed(4));
    }
  }

  // What the zoom of the canvas stage (`.canvas-stage` takes CSS `zoom`) does to the numbers the page reads. The pointer
  // (`clientX`) is in screen px and so is the box of a zoomed element in an engine that follows the standardized `zoom`
  // (Chromium 128+, WebKit 26.4+). Before it, WebKit answers `getBoundingClientRect` in the unzoomed units of the element
  // (PD-456). `screenRect` is the box in screen px on both; `toLayout` turns a distance the pointer moved into the px of the
  // layout the stage holds (a column width, a position of an object).
  const STAGE = ".canvas-stage";
  let rectInScreenUnits = null;

  // True when `getBoundingClientRect` of a zoomed element answers in screen px; asked once with a 10px box at `zoom: 2`.
  function reportsScreenUnits() {
    if (rectInScreenUnits !== null) return rectInScreenUnits;
    const probe = host.document.createElement("div");
    Object.assign(probe.style, { position: "absolute", left: "-100px", top: "0", width: "10px", height: "10px", zoom: "2", visibility: "hidden" });
    host.document.body.appendChild(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    rectInScreenUnits = width !== 10;
    return rectInScreenUnits;
  }

  // The zoom of the stage as a factor (150% is 1.5); 1 without a stage or a zoom. A slide window scales its slide stage
  // alone (a transform) and leaves the canvas (and the rail and notes around it) at 100%.
  function scale() {
    const slide = host.document?.getElementById?.("slide-stage-box");
    const slideScale = Number.parseFloat(slide?.style?.getPropertyValue?.("--slide-scale") || "");
    if (slideScale > 0) return slideScale;
    const percent = Number.parseFloat(slide?.style?.zoom || host.document?.querySelector?.(STAGE)?.style?.zoom);
    return percent > 0 ? percent / 100 : 1;
  }

  const toLayout = (screenPx) => screenPx / scale();
  const elementOf = (node) => (typeof node?.closest === "function" ? node : node?.parentElement || null);

  // CSS `zoom` factor on an ancestor stage of `el`. A transformed slide stage (`--slide-scale`) already reports screen
  // px and leaves `.canvas-stage` unzoomed, so both the slide stage and surrounding chrome return `1` here.
  function cssZoomOf(el) {
    const slideStage = el.closest?.("#slide-stage-box");
    if (slideStage?.style?.getPropertyValue?.("--slide-scale")) return 1;
    const slideZoom = Number.parseFloat(slideStage?.style?.zoom || "");
    if (slideZoom > 0) return slideZoom / 100;
    const stageZoom = Number.parseFloat(el.closest?.(STAGE)?.style?.zoom || "");
    return stageZoom > 0 ? stageZoom / 100 : 1;
  }

  // Factor needed to turn a DOM box (`getBoundingClientRect`, `Range.getClientRects`) of `node` into screen px.
  // A transformed slide stage already reports its drawn box in screen px; CSS zoom inside the canvas does not before the standard.
  function rectScale(node) {
    const el = elementOf(node);
    if (!el) return 1;
    const k = cssZoomOf(el);
    return k !== 1 && !reportsScreenUnits() ? k : 1;
  }

  // Factor by which CSS layout metrics (`fontSize`, `padding`, `lineHeight`, `scrollLeft`) of `node` are visually scaled on screen.
  function visualScale(node) {
    const el = elementOf(node);
    if (!el) return 1;
    const slideScale = Number.parseFloat(el.closest?.("#slide-stage-box")?.style?.getPropertyValue?.("--slide-scale") || "");
    if (slideScale > 0) return slideScale;
    return cssZoomOf(el);
  }

  // Turns a DOM rect (`getBoundingClientRect` or `Range.getClientRects`) associated with `node` into screen px.
  function toScreenRect(rect, node) {
    if (!rect) return rect;
    const k = rectScale(node);
    if (k === 1) return rect;
    const [left, top, width, height] = [rect.left * k, rect.top * k, rect.width * k, rect.height * k];
    return { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height };
  }

  // The box of `el` in screen px, like the pointer: what `getBoundingClientRect` says where the engine follows the standard,
  // that box times the zoom of the stage where it does not.
  function screenRect(el) {
    return toScreenRect(el.getBoundingClientRect(), el);
  }

  // `100vh` in px, for a length inside the stage that must not depend on how the engine zooms `vh` (`.slide-stage`).
  const syncViewportHeight = () => host.document?.documentElement?.style?.setProperty("--window-height", (host.innerHeight || 0) + "px");
  if (host.innerHeight > 0) {
    syncViewportHeight();
    host.addEventListener?.("resize", syncViewportHeight);
  }

  host.__CONSORSOFFICE_ZOOM__ = Object.assign(host.__CONSORSOFFICE_ZOOM__ || {}, { scale, toLayout, screenRect, toScreenRect, visualScale });
  host.__CONSORSOFFICE_ZOOM_RANGE__ = { rangeOf, step, syncSlider, SHEET_MIN: SHEET.min, SHEET_MAX: SHEET.max };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
