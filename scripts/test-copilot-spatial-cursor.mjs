import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPerformParts, loadUiModule } from "./test-support/load-ui-module.mjs";

// PD-534: SLIDE/BOARD spatial cursor (placement/movement pointer playback, focus panning).
// PD-769: contracts that pin the existing spatial helpers, performer integration and real-UI pan ordering.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function instantTiming() {
  let t = 0;
  return {
    now: () => (t += 1000),
    requestAnimationFrame: (fn) => setImmediate(() => fn(t)),
    cancelAnimationFrame: (id) => clearImmediate(id),
  };
}

function makeCursor(events) {
  return {
    timing: instantTiming(),
    show() {},
    setStatus() {},
    hide() {},
    destroy() {},
    async exit() {},
    place(x, y) { events.push(["place", Math.round(x), Math.round(y)]); },
    async moveTo(x, y) { events.push(["move", Math.round(x), Math.round(y)]); return true; },
    async animate(ms, step) { events.push(["animate", ms]); step(1); return true; },
    press(down) { events.push(["press", Boolean(down)]); },
    setSelection() {},
    setCaret() {},
    setIdle() {},
    interrupt() {},
  };
}

function makeSlideStage() {
  let scrollLeft = 0;
  let scrollTop = 0;
  const container = {
    id: "slide-main-col",
    scrollWidth: 4000,
    clientWidth: 800,
    scrollHeight: 2600,
    clientHeight: 600,
    get scrollLeft() { return scrollLeft; },
    set scrollLeft(v) { scrollLeft = Number(v) || 0; },
    get scrollTop() { return scrollTop; },
    set scrollTop(v) { scrollTop = Number(v) || 0; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }),
    parentElement: { id: "pane-slide", parentElement: null },
  };
  const stage = {
    dataset: {},
    parentElement: container,
    // 200% zoom of a 960x540 stage inside the scroll container.
    getBoundingClientRect: () => ({ left: 100 - scrollLeft, top: 50 - scrollTop, width: 1920, height: 1080, right: 100 - scrollLeft + 1920, bottom: 50 - scrollTop + 1080 }),
  };
  return { container, stage };
}

function createSlidePerformer(env, { stage, layer, deck, cursor }) {
  const byId = { "slide-stage-box": stage, "slide-canvas-layer": layer };
  env.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__ = {
    stageSizeOf: () => ({ w: 960, h: 540 }),
    normalizeLayout: (x) => String(x || "blank"),
    normalizeTransition: (x) => String(x || "none"),
    normalizeSlideElement: (raw, _aspect, id) => ({
      id: raw.id || id,
      kind: raw.kind || "shape",
      x: Number(raw.x ?? 0),
      y: Number(raw.y ?? 0),
      w: Number(raw.w ?? 100),
      h: Number(raw.h ?? 60),
      text: String(raw.text ?? ""),
    }),
    buildElementDom: (_doc, el) => {
      const card = {
        dataset: { elementId: el.id },
        classList: { contains: () => false, toggle() {} },
        querySelector: () => null,
        remove() {
          const at = layer.children.indexOf(card);
          if (at >= 0) layer.children.splice(at, 1);
        },
      };
      return card;
    },
    positionElementDom() {},
  };
  return env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: {
      addEventListener() {},
      removeEventListener() {},
      getElementById: (id) => byId[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ dataset: {}, classList: { contains: () => false, toggle() {} }, style: {}, querySelector: () => null, remove() {} }),
    },
    docBlocksOf: () => [],
    getWorkspacePanels: () => null,
    slideDeckState: deck,
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => cursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => { setImmediate(fn); return 1; },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
  });
}

test("PD-769: SLIDE place scrolls the stage into view before the pointer drags the new shape", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-spatial.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const events = [];
  const cursor = makeCursor(events);
  const { container, stage } = makeSlideStage();
  const layer = { children: [], appendChild(card) { this.children.push(card); } };
  const deck = [{ aspect: "16:9", title: "", lower: "", notes: "", elements: [] }];
  const performer = createSlidePerformer(env, { stage, layer, deck, cursor });

  const res = await performer.perform("SLIDE", [{
    op: "slide.add_element",
    index: 0,
    element: { kind: "shape", x: 1200, y: 700, w: 200, h: 100, text: "" },
  }]).done;

  assert.equal(res.completed, true);
  assert.equal(container.scrollLeft, 2300, "stage scrolled horizontally to the new shape");
  assert.equal(container.scrollTop, 1250, "stage scrolled vertically to the new shape");
  const panIdx = events.findIndex((e) => e[0] === "animate" && e[1] === 260);
  const moveIdx = events.findIndex((e) => e[0] === "move");
  const drawIdx = events.findIndex((e) => e[0] === "animate" && e[1] === 420);
  assert.ok(panIdx >= 0 && panIdx < moveIdx && moveIdx < drawIdx, "pan animation runs before pointer move and draw gesture");
  assert.deepEqual(events[moveIdx], ["move", 200, 200], "pointer lands on the shape origin after the stage scroll");
  const places = events.filter((e) => e[0] === "place");
  assert.deepEqual(places.at(-1), ["place", 600, 400], "draw gesture ends at the shape's bottom-right corner");
  assert.equal(layer.children.length, 0, "temporary shape card is cleaned up after the performance");
});

test("PD-769: SLIDE move focuses the destination and drags the shape from its old center to the new center", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-spatial.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const events = [];
  const cursor = makeCursor(events);
  const { container, stage } = makeSlideStage();
  const existing = {
    dataset: { elementId: "el-1" },
    classList: { contains: () => false, toggle() {} },
  };
  const layer = { children: [existing], appendChild(card) { this.children.push(card); } };
  const deck = [{
    aspect: "16:9",
    title: "",
    lower: "",
    notes: "",
    elements: [{ id: "el-1", kind: "shape", x: 40, y: 40, w: 200, h: 80, text: "" }],
  }];
  const positions = [];
  const performer = createSlidePerformer(env, { stage, layer, deck, cursor });
  env.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__.positionElementDom = (_card, at) => { positions.push({ ...at }); };

  const res = await performer.perform("SLIDE", [{
    op: "slide.update",
    index: 0,
    elements: [{ id: "el-1", kind: "shape", x: 1200, y: 700, w: 200, h: 100, text: "" }],
  }]).done;

  assert.equal(res.completed, true);
  assert.equal(container.scrollLeft, 2300, "stage scrolled horizontally to the destination");
  assert.equal(container.scrollTop, 1250, "stage scrolled vertically to the destination");
  const panIdx = events.findIndex((e) => e[0] === "animate" && e[1] === 260);
  const moveIdx = events.findIndex((e) => e[0] === "move");
  const dragIdx = events.findIndex((e) => e[0] === "animate" && e[1] === 480);
  assert.ok(panIdx >= 0 && panIdx < moveIdx && moveIdx < dragIdx, "pan animation runs before pointer move and move drag");
  const places = events.filter((e) => e[0] === "place");
  assert.deepEqual(places.at(-1), ["place", 400, 300], "move drag ends at the new shape center");
  assert.deepEqual(positions.at(-1), { x: 1200, y: 700, w: 200, h: 100 }, "shape reaches the requested geometry");
});

test("PD-769: BOARD drawNode pans the camera before the pointer draws the node at its projected frame", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-spatial.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const events = [];
  const cursor = makeCursor(events);
  const vp = { panX: 0, panY: 0, zoom: 100 };
  const transforms = [];
  env.__CONSORSOFFICE_BASE_BOARD_HOST__ = {
    getBoardStudio: () => ({
      _styleHooks: {
        getMutableState: () => ({ viewport: vp }),
        applyViewportTransform() { transforms.push({ ...vp }); },
      },
    }),
  };
  const boardViewport = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }) };
  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: {
      addEventListener() {},
      removeEventListener() {},
      getElementById: () => null,
      querySelector: (sel) => (sel === "#board-viewport" ? boardViewport : null),
      querySelectorAll: () => [],
      createElement: () => ({ className: "", style: {}, hidden: false, textContent: "", remove() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 }) }),
    },
    docBlocksOf: () => [],
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => cursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => { setImmediate(fn); return 1; },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
    boardApi: {
      existing: () => [],
      frames: () => [{ x: 1800, y: 1200, w: 164, h: 84 }],
    },
  });

  const res = await performer.perform("BOARD", [{
    op: "board.add_graph",
    nodes: [{ id: "n1" }],
  }]).done;

  assert.equal(res.completed, true);
  assert.deepEqual(vp, { panX: -1482, panY: -942, zoom: 100 }, "camera centers the distant node");
  assert.ok(transforms.length >= 1, "viewport transform applied");
  const panIdx = events.findIndex((e) => e[0] === "animate" && e[1] === 260);
  const moveIdx = events.findIndex((e) => e[0] === "move");
  const drawIdx = events.findIndex((e) => e[0] === "animate" && e[1] === 420);
  assert.ok(panIdx >= 0 && panIdx < moveIdx && moveIdx < drawIdx, "camera pan finishes before pointer move and draw gesture");
  const spatial = env.__CONSORSOFFICE_COPILOT_SPATIAL__;
  const box = spatial.worldRectToScreen({ x: 1800, y: 1200, w: 164, h: 84 }, vp, { left: 0, top: 0, width: 800, height: 600 });
  assert.deepEqual(events[moveIdx], ["move", Math.round(box.left), Math.round(box.top)], "pointer starts at the projected node origin");
  const places = events.filter((e) => e[0] === "place");
  assert.deepEqual(places.at(-1), ["place", Math.round(box.left + box.width), Math.round(box.top + box.height)], "draw gesture ends at the projected node corner");
});

test("PD-769: SLIDE and BOARD real planners emit pan steps before their drag gestures", () => {
  const env = {};
  loadUiModule(UI("copilot-spatial.js"), env);
  loadUiModule(UI("copilot-real-slide.js"), env);
  loadUiModule(UI("copilot-real-ext.js"), env);

  const stageBox = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 960, height: 540, right: 1060, bottom: 590 }) };
  const slideDeck = [{ aspect: "16:9", elements: [] }];
  env.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__ = {
    stageSizeOf: () => ({ w: 960, h: 540 }),
    normalizeSlideElement: (raw, _aspect, id) => ({ ...raw, id: raw.id || id }),
  };
  const slidePlanner = env.__CONSORSOFFICE_COPILOT_REAL_SLIDE__.createSlidePlanner({
    document: {
      getElementById: (id) => (id === "slide-stage-box" ? stageBox : null),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    slideDeckState: slideDeck,
    getActiveSlideIndex: () => 0,
  });
  const slidePlan = slidePlanner.plan({
    op: "slide.add_element",
    index: 0,
    element: { kind: "textbox", x: 800, y: 420, w: 120, h: 60, text: "상자" },
  });
  assert.ok(slidePlan, "slide textbox plan is produced");
  const slidePanIdx = slidePlan.steps.findIndex((s) => s.act === "pan");
  const slideDragIdx = slidePlan.steps.findIndex((s) => s.act === "drag");
  assert.ok(slidePanIdx >= 0 && slideDragIdx > slidePanIdx, "SLIDE plan pans to the placement frame before dragging");
  const slideFrame = slidePlan.steps[slidePanIdx].slideFrame();
  assert.equal(slideFrame.left, 100 + 800, "slideFrame projects stage x to screen coordinates");
  assert.equal(slideFrame.top, 50 + 420, "slideFrame projects stage y to screen coordinates");

  const boardExisting = { x: 0, y: 0, w: 100, h: 50 };
  const boardWant = { x: 1800, y: 1200, w: 164, h: 84 };
  env.__CONSORSOFFICE_BASE_BOARD_HOST__ = {
    getBoardStudio: () => ({ getState: () => ({ nodes: [boardExisting] }) }),
  };
  const boardPlanner = env.__CONSORSOFFICE_COPILOT_REAL_EXT__.createBoardPlanner({
    document: { querySelector: () => null, querySelectorAll: () => [] },
    boardApi: {
      existing: () => [boardExisting],
      frames: () => [boardWant],
    },
  });
  const boardPlan = boardPlanner.plan({ op: "board.add_graph", nodes: [{ id: "n1", text: "목표" }] });
  assert.ok(boardPlan, "board node plan is produced");
  const boardPans = boardPlan.steps.filter((s) => s.act === "pan");
  const boardDrags = boardPlan.steps.filter((s) => s.act === "drag");
  assert.equal(boardPans.length, 2, "board plan pans before moving and before resizing");
  assert.equal(boardDrags.length, 2, "board plan drags the node and its resize handle");
  const panBounds = boardPans[0].boardBounds();
  assert.deepEqual(panBounds, { x: 0, y: 0, w: 1964, h: 1284 }, "first pan bounds include both current and target frames");
  assert.deepEqual(boardPans[1].boardBounds, boardWant, "second pan bounds target the final node frame");
  const dragIndices = boardDrags.map((s) => boardPlan.steps.indexOf(s));
  const panIndices = boardPans.map((s) => boardPlan.steps.indexOf(s));
  assert.ok(panIndices[0] < dragIndices[0] && dragIndices[0] < panIndices[1] && panIndices[1] < dragIndices[1], "each pan precedes its following drag");
});

test("PD-769: spatial helpers handle focus edges, reduced motion, zoom-out fit and invalid bounds", async () => {
  const env = {};
  loadUiModule(UI("copilot-spatial.js"), env);
  const spatial = env.__CONSORSOFFICE_COPILOT_SPATIAL__;

  assert.deepEqual(spatial.unionBounds(null, null), null, "both invalid bounds yield null");
  assert.deepEqual(spatial.unionBounds({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 30, w: 0, h: 5 }), { x: 0, y: 0, w: 10, h: 10 }, "invalid second bounds keep the first");
  assert.equal(spatial.worldRectToScreen({ x: 0, y: 0, w: 0, h: 10 }, { panX: 0, panY: 0, zoom: 100 }, { left: 0, top: 0, width: 800, height: 600 }), null, "non-positive frame rejected");

  const fit = spatial.computeBoardFocusViewport(
    { panX: 0, panY: 0, zoom: 100 },
    { x: 0, y: 0, w: 1600, h: 1200 },
    { width: 800, height: 600 },
  );
  assert.equal(fit.needed, true);
  assert.ok(fit.viewport.zoom < 100 && fit.viewport.zoom >= 25, "large bounds zoom out within the board minimum");
  const projected = spatial.worldRectToScreen({ x: 0, y: 0, w: 1600, h: 1200 }, fit.viewport, { left: 0, top: 0, width: 800, height: 600 });
  assert.ok(Math.abs(projected.left + projected.width / 2 - 400) < 1, "fitted bounds center horizontally");
  assert.ok(Math.abs(projected.top + projected.height / 2 - 300) < 1, "fitted bounds center vertically");

  let scrollLeft = 0;
  const container = {
    scrollWidth: 1600, clientWidth: 800, scrollHeight: 1200, clientHeight: 600,
    get scrollLeft() { return scrollLeft; },
    set scrollLeft(v) { scrollLeft = Number(v) || 0; },
    scrollTop: 0,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    parentElement: null,
  };
  const stageEl = { parentElement: container };
  let animated = false;
  const moved = await spatial.focusSlideArea(stageEl, { left: 1100, top: 750, width: 200, height: 100 }, {
    cursor: { animate: async () => { animated = true; } },
    reducedMotion: true,
  });
  assert.equal(moved, true);
  assert.equal(animated, false, "reduced motion scrolls without animating");
  assert.ok(scrollLeft > 0);

  const idle = await spatial.focusSlideArea(stageEl, { left: 100, top: 100, width: 100, height: 50 }, {
    cursor: { animate: async () => { animated = true; } },
  });
  assert.equal(idle, false, "target already inside the padded container does not scroll");
  assert.equal(animated, false);

  const fallbackCalls = [];
  const plainStage = { parentElement: null, scrollIntoView: (opts) => fallbackCalls.push(opts) };
  assert.equal(await spatial.focusSlideArea(plainStage, { left: 10, top: 10, width: 20, height: 20 }), false);
  assert.deepEqual(fallbackCalls, [{ block: "nearest", inline: "nearest" }], "stage without scroll container falls back to scrollIntoView");
});
