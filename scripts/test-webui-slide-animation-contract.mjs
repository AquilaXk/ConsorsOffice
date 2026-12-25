import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-899: SLIDE object animation contract: effect kinds, direction/time/delay bounds and corrupt input,
// start conditions, order/copy/delete state, save/restore round trips, slide/module switch separation,
// and docs/notice cross references.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function load(...parts) {
  const env = {};
  for (const part of parts) loadUiModule(UI(part), env);
  return env;
}

async function openSlide(win) {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=" + win });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

const $ = (document, id) => document.getElementById(id);
const run = (h, name) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
const status = (h) => $(h.document, "status-command-feedback").textContent;
const add = (canvas, over = {}) => canvas.addElement({ kind: "textbox", x: 40, y: 40 + (canvas.getElements().length * 80), w: 300, h: 60, text: "글", fontSizePt: 18, ...over });
const change = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
};
const undo = async (h) => {
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(6);
};

test("the file model keeps every offered effect and normalises hostile classes, times, directions, options and colors", () => {
  const { __CONSORSOFFICE_SLIDE_EXT__: ext } = load("slide-fx.js", "slide-ext.js");
  const ids = new Set(["a", "b"]);
  const base = { target: "a", start: "onClick", durationMs: 500, delayMs: 0, direction: "bottom" };
  const keepOne = (over) => ext.normalize({ anims: [{ ...base, ...over }] }, ids).anims ?? [];

  for (const [cls, effects] of Object.entries(ext.CLASS_EFFECTS)) {
    for (const effect of effects) {
      const extra = effect === "motionPath" ? { path: "M 0 0 L 0.25 0 E" } : {};
      const kept = keepOne({ class: cls, effect, ...extra });
      assert.equal(kept.length, 1, `${cls}:${effect}`);
      assert.deepEqual([kept[0].class, kept[0].effect], [cls, effect]);
    }
  }
  for (const hostile of [
    { class: "__proto__", effect: "fade" }, { class: "constructor", effect: "fade" },
    { class: "toString", effect: "fade" }, { class: "hasOwnProperty", effect: "fade" },
    { class: "entrance", effect: "__proto__" }, { class: "entrance", effect: "constructor" },
    { class: "emphasis", effect: "shape" }, { class: "exit", effect: "spin" },
    { class: "path", effect: "fade" }, { class: "entrance", effect: "__proto__" },
  ]) {
    assert.deepEqual(keepOne(hostile), [], JSON.stringify(hostile));
  }
  assert.equal(ext.normalize({ anims: [{ class: "entrance", effect: "fade" }] }, ids).anims, undefined, "missing target is dropped");
  assert.equal(ext.normalize({ anims: "bad" }, ids).anims, undefined, "non-array anims are empty");

  for (const value of [undefined, null, "", "  ", NaN, Infinity, -Infinity, true, false, [], {}, [500]]) {
    const [kept] = keepOne({ class: "entrance", effect: "fade", durationMs: value, delayMs: value });
    assert.equal(kept.durationMs, 500, `duration fallback ${String(value)}`);
    assert.equal(kept.delayMs, 0, `delay fallback ${String(value)}`);
  }
  for (const [value, want] of [[-5, 0], [0, 0], [1, 1], [700, 700], ["750", 750], [60000, 60000], [99999, 60000]]) {
    const [kept] = keepOne({ class: "entrance", effect: "fade", durationMs: value, delayMs: value });
    assert.equal(kept.durationMs, want, `duration ${value}`);
    assert.equal(kept.delayMs, want, `delay ${value}`);
  }
  for (const [start, want] of [["onClick", "onClick"], ["withPrevious", "withPrevious"], ["afterPrevious", "afterPrevious"], ["bogus", "onClick"], [undefined, "onClick"]]) {
    assert.equal(keepOne({ class: "entrance", effect: "fade", start })[0].start, want);
  }

  for (const effect of ["fly", "wipe", "blinds"]) {
    for (const direction of ["left", "right", "top", "bottom"]) {
      assert.equal(keepOne({ class: "entrance", effect, direction })[0].direction, direction, `${effect} ${direction}`);
    }
    assert.equal(keepOne({ class: "entrance", effect, direction: "bogus" })[0].direction, "bottom");
  }
  assert.equal(keepOne({ class: "entrance", effect: "shape", direction: "out" })[0].direction, "out");
  assert.equal(keepOne({ class: "entrance", effect: "shape", direction: "in" })[0].direction, "in");
  assert.equal(keepOne({ class: "entrance", effect: "shape", direction: "left" })[0].direction, "in");
  assert.equal(keepOne({ class: "exit", effect: "shape", direction: "bottom" })[0].direction, "out");
  assert.equal(keepOne({ class: "entrance", effect: "fade", direction: "left" })[0].direction, "bottom");

  for (const [effect, options, fallback] of [["shape", [0, 1, 2, 3], 0], ["wheel", [1, 2, 3, 4, 8], 4], ["split", [0, 1, 2, 3], 2]]) {
    for (const option of options) assert.equal(keepOne({ class: "entrance", effect, option })[0].option, option);
    for (const option of [5, 99, -1, "4", null, {}, [], NaN, Infinity]) {
      assert.equal(keepOne({ class: "entrance", effect, option })[0].option, fallback, `${effect} ${String(option)}`);
    }
  }
  assert.equal(keepOne({ class: "exit", effect: "split", option: 99 })[0].option, 3);
  assert.equal(keepOne({ class: "entrance", effect: "fade", option: 3 })[0].option, 0);

  assert.equal(keepOne({ class: "emphasis", effect: "lineColor", color: "#12ab9f" })[0].color, "12AB9F");
  assert.equal(keepOne({ class: "emphasis", effect: "lineColor", color: "bogus" })[0].color, undefined);
  assert.equal(keepOne({ class: "entrance", effect: "fade", color: "112233" })[0].color, undefined);
  assert.equal(keepOne({ class: "path", effect: "motionPath" }).length, 0);
  assert.equal(keepOne({ class: "path", effect: "motionPath", path: "M 0 0 L 1 1 E" })[0].path, "M 0 0 L 1 1 E");
  assert.equal(keepOne({ class: "entrance", effect: "fade", trigger: "b" })[0].trigger, "b");
  assert.equal(keepOne({ class: "entrance", effect: "fade", trigger: "gone" }).length, 0);
  const many = Array.from({ length: 300 }, () => ({ ...base, class: "entrance", effect: "fade" }));
  assert.equal(ext.normalize({ anims: many }, ids).anims.length, ext.MAX_ANIMS);
  assert.equal(ext.MAX_ANIMS, 256);
});

test("the show effects bound corrupt options, directions and colors without throwing", () => {
  const { __CONSORSOFFICE_SLIDE_SHOW_EFFECTS__: effects } = load("slide-show-effects.js");
  const rect = { height: 200 };
  const kf = (over) => effects.keyframes({ class: "entrance", effect: "shape", option: 0, direction: "in", ...over }, "", rect);
  for (const option of ["__proto__", "constructor", "toString", -1, 4, 99, null, NaN]) {
    assert.deepEqual(kf({ option }), kf({ option: 0 }), `shape ${String(option)}`);
    const wheel = { class: "entrance", effect: "wheel" };
    assert.deepEqual(kf({ ...wheel, option }), kf({ ...wheel, option: 4 }), `wheel ${String(option)}`);
    assert.deepEqual(kf({ ...wheel, option, class: "exit" }), kf({ ...wheel, option: 4, class: "exit" }), `exit wheel ${String(option)}`);
    const split = { class: "entrance", effect: "split" };
    assert.deepEqual(kf({ ...split, option }), kf({ ...split, option: 2 }), `split ${String(option)}`);
    assert.deepEqual(kf({ ...split, option, class: "exit" }), kf({ ...split, option: 3, class: "exit" }), `exit split ${String(option)}`);
  }
  const color = (value) => effects.keyframes({ class: "emphasis", effect: "lineColor", color: value }, "", rect)[1].outline;
  assert.match(color("12AB9F"), /#12AB9F/);
  for (const value of ["__proto__", "red;background:url(x)", "", null]) assert.match(color(value), /#ED7D31/);
  assert.equal(effects.keyframes({ class: "entrance", effect: "float" }, "", null)[0].transform.includes("NaN"), false);
  for (const effect of Object.values(load("slide-fx.js", "slide-ext.js").__CONSORSOFFICE_SLIDE_EXT__.CLASS_EFFECTS).flat()) {
    if (effect === "motionPath") continue;
    assert.doesNotThrow(() => effects.keyframes({ class: "entrance", effect, option: 0, direction: "bottom" }, "", rect), effect);
  }
});

test("click steps order click, with previous and after previous, and corrupt starts count as clicks", () => {
  const { __CONSORSOFFICE_SHOW_CLICK_STEPS__: steps } = load("slide-show-anim.js");
  const anim = (target, start) => ({ target, start });
  const clicks = steps([
    anim("a", "onClick"), anim("b", "withPrevious"), anim("c", "afterPrevious"),
    anim("d", "withPrevious"), anim("e", "afterPrevious"), anim("f", "onClick"),
  ]);
  assert.deepEqual(clicks.map((click) => click.map((group) => group.map((a) => a.target))), [[["a", "b"], ["c", "d"], ["e"]], [["f"]]]);
  assert.deepEqual(steps([anim("x", "withPrevious"), anim("y", "afterPrevious")]).map((c) => c.map((g) => g.map((a) => a.target))), [[["x"], ["y"]]]);
  assert.deepEqual(steps([anim("a", "onClick"), anim("b", "bogus"), anim("c", undefined)]).map((c) => c.map((g) => g.map((a) => a.target))), [[["a"]], [["b"]], [["c"]]]);
});

test("the show timeline cancels stale animations, settles a step before the next, and waits for an auto-started first step", async () => {
  const timers = [];
  const cards = new Map();
  const animations = [];
  function makeCard(id) {
    const style = { visibility: "", transform: "" };
    const card = {
      id, style, dataset: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50 }),
      animate(keyframes, options) {
        let resolve;
        let reject;
        const anim = {
          el: card, keyframes, options, canceled: false, finished: false,
          finishedPromise: null,
          cancel() {
            if (this.canceled) return;
            this.canceled = true;
            reject(new Error("cancel"));
          },
          finish() {
            if (this.finished || this.canceled) return;
            this.finished = true;
            resolve();
          },
          complete() {
            if (this.finished || this.canceled) return;
            this.finished = true;
            resolve();
          },
        };
        anim.finishedPromise = new Promise((res, rej) => { resolve = res; reject = rej; });
        Object.defineProperty(anim, "finished", { get() { return anim.finishedPromise; } });
        animations.push(anim);
        return anim;
      },
    };
    cards.set(id, card);
    return card;
  }
  const layer = {
    querySelector: (selector) => cards.get(selector) || null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 }),
  };
  const env = {
    __CONSORSOFFICE_SLIDE_GROUP__: { leavesOf: (_slide, id) => [id], cardSelector: (id) => id },
    __CONSORSOFFICE_SLIDE_ANIM_PATH__: { sample: () => [[0, 0], [0.25, 0]] },
    __CONSORSOFFICE_SLIDE_PARITY__: { playAnimSound: () => true },
    setTimeout: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => { if (timer) timer.cleared = true; },
  };
  loadUiModule(UI("slide-show-anim.js"), env);
  const show = env.__CONSORSOFFICE_CREATE_SHOW_ANIM__();
  const frame = { querySelector: (selector) => (selector === ".slide-canvas-layer--static" ? layer : null) };
  const flush = async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };

  for (const id of ["a", "b"]) makeCard(id);
  const slide1 = { anims: [
    { target: "a", class: "entrance", effect: "fade", start: "afterPrevious", durationMs: 1000, delayMs: 0, direction: "bottom" },
    { target: "b", class: "entrance", effect: "fade", start: "onClick", durationMs: 500, delayMs: 0, direction: "bottom" },
  ] };
  show.start(frame, slide1, { complete: false });
  assert.equal(animations.length, 1, "the auto-started first step plays on entry");
  assert.equal(show.playedCount(), 1);
  let done = 0;
  show.playAll(() => { done += 1; });
  assert.equal(animations.length, 1, "preview waits for the auto-started first step");
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 1000);
  assert.equal(done, 0);
  timers[0].fn();
  assert.equal(animations.length, 2, "the next click step plays after the first ends");
  assert.equal(timers.length, 2);
  assert.equal(timers[1].ms, 500);
  timers[1].fn();
  assert.equal(done, 1);
  assert.equal(timers[1].ms, 500);

  // A stale finished callback of the previous slide cannot settle the new slide's card.
  const old = animations[1];
  old.complete();
  const slide2Card = makeCard("b");
  const slide2 = { anims: [{ target: "b", class: "emphasis", effect: "spin", start: "onClick", durationMs: 300, delayMs: 0, direction: "bottom" }] };
  show.start(frame, slide2, { complete: false });
  assert.equal(old.canceled, true, "starting another slide cancels the running animation");
  await flush();
  assert.equal(slide2Card.style.visibility, "", "an old animation must not change the new slide");

  // Going back cancels the earlier finished animation too, so its fill does not survive the reset.
  makeCard("a");
  const slide3 = { anims: [
    { target: "a", class: "exit", effect: "fade", start: "onClick", durationMs: 500, delayMs: 0, direction: "bottom" },
    { target: "a", class: "exit", effect: "fade", start: "onClick", durationMs: 500, delayMs: 0, direction: "bottom" },
  ] };
  show.start(frame, slide3, { complete: false });
  assert.equal(show.next(), true);
  const first = animations.at(-1);
  first.complete();
  await flush();
  assert.equal(show.next(), true);
  const second = animations.at(-1);
  assert.notEqual(first, second);
  assert.equal(show.back(), true);
  assert.equal(first.canceled, true, "the earlier finished fill is canceled on back");
  assert.equal(second.canceled, true);
  assert.equal(cards.get("a").style.visibility, "hidden");

  // finishRunning settles an exit synchronously before the following entrance starts.
  const bCard = makeCard("b");
  bCard.style.visibility = "hidden";
  const slide4 = { anims: [
    { target: "b", class: "exit", effect: "fade", start: "onClick", durationMs: 500, delayMs: 0, direction: "bottom" },
    { target: "b", class: "entrance", effect: "fade", start: "onClick", durationMs: 500, delayMs: 0, direction: "bottom" },
  ] };
  show.start(frame, slide4, { complete: false });
  assert.equal(show.next(), true);
  assert.equal(show.next(), true);
  await flush();
  assert.equal(bCard.style.visibility, "visible", "the later entrance stays visible");
  show.stopPreview();
  assert.equal(animations.at(-1).canceled, true, "stopping the show cancels its running animation");
});

test("the animation pane edits order, removal and bounded controls as one undo step and discards a closed draft", async () => {
  const h = await openSlide("w-slide-anim-pane");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  add(canvas);
  add(canvas);
  const [a, b] = canvas.getElements().map((e) => e.id);
  const slide = canvas.currentSlide();
  canvas.selectElement(a);
  run(h, "anim:entrance:fade");
  run(h, "anim:emphasis:spin");
  canvas.selectElement(b);
  run(h, "anim:exit:wipe");
  assert.deepEqual(slide.anims.map((x) => `${x.target}:${x.class}:${x.effect}`), [`${a}:entrance:fade`, `${a}:emphasis:spin`, `${b}:exit:wipe`]);

  run(h, "anim-pane");
  await flushAsyncTurns(2);
  const dlg = $(h.document, "slide-anim-dialog");
  const list = $(h.document, "slide-anim-list");
  assert.equal(dlg.open, true);
  assert.equal(list.children.length, 3);
  h.userClick(list.children[2]);
  h.userClick($(h.document, "btn-slide-anim-up"));
  assert.deepEqual([...list.children].map((li) => li.textContent.slice(0, 3)), ["1. ", "2. ", "3. "]);
  h.userClick($(h.document, "btn-slide-anim-ok"));
  assert.equal(dlg.open, false);
  assert.deepEqual(slide.anims.map((x) => x.effect), ["fade", "wipe", "spin"]);
  await undo(h);
  assert.deepEqual(canvas.currentSlide().anims.map((x) => x.effect), ["fade", "spin", "wipe"], "the reorder is one undo step");

  run(h, "anim-pane");
  await flushAsyncTurns(2);
  h.userClick(list.children[1]);
  h.userClick($(h.document, "btn-slide-anim-remove"));
  assert.equal(list.children.length, 2);
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  assert.equal(dlg.open, false);
  assert.deepEqual(canvas.currentSlide().anims.map((x) => x.effect), ["fade", "spin", "wipe"], "a closed pane discards the draft");

  run(h, "anim-pane");
  await flushAsyncTurns(2);
  h.userClick(list.children[0]);
  const effect = $(h.document, "slide-anim-effect");
  const start = $(h.document, "slide-anim-start");
  const direction = $(h.document, "slide-anim-direction");
  const duration = $(h.document, "slide-anim-duration");
  const delay = $(h.document, "slide-anim-delay");
  change(effect, "entrance:shape");
  assert.equal(direction.value, "in", "a new shape effect resets to its default direction");
  change(start, "afterPrevious");
  change(duration, "");
  change(delay, "999");
  assert.equal(duration.value, "0");
  assert.equal(delay.value, "60");
  change(duration, "-5");
  change(delay, "61");
  assert.equal(duration.value, "0");
  assert.equal(delay.value, "60");
  change(duration, "1.25");
  change(delay, "0.5");
  change(start, "bogus");
  change(direction, "bogus");
  change(effect, "__proto__:fade");
  h.userClick($(h.document, "btn-slide-anim-ok"));
  const edited = canvas.currentSlide().anims[0];
  assert.deepEqual([edited.class, edited.effect, edited.direction, edited.start, edited.durationMs, edited.delayMs], ["entrance", "shape", "in", "onClick", 1250, 500]);
  assert.ok(canvas.currentSlide().anims.every((x) => ["onClick", "withPrevious", "afterPrevious"].includes(x.start)));
  await undo(h);
  assert.equal(canvas.currentSlide().anims[0].effect, "fade");
});

test("animation copy replaces targets in source order, locks on double click, and disarms on source delete or slide/module switch", async () => {
  const h = await openSlide("w-slide-anim-copy");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  for (let i = 0; i < 3; i += 1) add(canvas);
  const [a, b, c] = canvas.getElements().map((e) => e.id);
  const slide = canvas.currentSlide();
  const layer = $(h.document, "slide-canvas-layer");
  const btn = $(h.document, "btn-slide-anim-painter");
  canvas.selectElement(a);
  run(h, "anim:entrance:fly");
  run(h, "anim:emphasis:spin");
  canvas.currentSlide().anims[0].direction = "left";
  canvas.currentSlide().anims[1].durationMs = 900;
  canvas.selectElement(b);
  run(h, "anim:entrance:fade");
  const rules = h.host.__CONSORSOFFICE_SLIDE_ANIM_COPY_RULES__;
  const sourceAnims = slide.anims.filter((x) => x.target === a);
  const copied = rules.copiesFor(slide.anims, a, b);
  assert.deepEqual(copied.map((x) => [x.target, x.class, x.effect, x.durationMs]), [[b, "entrance", "fly", 500], [b, "emphasis", "spin", 900]]);
  assert.deepEqual(slide.anims.filter((x) => x.target === a), sourceAnims, "the copy does not mutate the source");
  const replaced = rules.applyCopies(slide.anims, a, [b, c]);
  assert.deepEqual(replaced.filter((x) => x.target === b).map((x) => x.effect), ["fly", "spin"]);
  assert.deepEqual(replaced.filter((x) => x.target === c).map((x) => x.effect), ["fly", "spin"], "copies go at the end in target order");
  assert.equal(replaced.filter((x) => x.target === b).some((x) => x.effect === "fade"), false, "the target's old animation is replaced");

  // One click arms for one object, the second click of a double click keeps copying until Esc.
  canvas.selectElement(a);
  h.userClick(btn);
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  canvas.selectElement(b);
  layer.dispatchEvent({ type: "click", bubbles: true });
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.deepEqual(slide.anims.filter((x) => x.target === b).map((x) => x.effect), ["fly", "spin"]);
  canvas.selectElement(c);
  layer.dispatchEvent({ type: "click", bubbles: true });
  assert.deepEqual(slide.anims.filter((x) => x.target === c), [], "the single use did not stay armed");

  canvas.selectElement(a);
  btn.dispatchEvent({ type: "click", detail: 1, bubbles: true });
  btn.dispatchEvent({ type: "click", detail: 2, bubbles: true });
  canvas.selectElement(b);
  layer.dispatchEvent({ type: "click", bubbles: true });
  canvas.selectElement(c);
  layer.dispatchEvent({ type: "click", bubbles: true });
  assert.equal(btn.getAttribute("aria-pressed"), "true", "locked copy keeps copying");
  assert.deepEqual(slide.anims.filter((x) => x.target === c).map((x) => x.effect), ["fly", "spin"]);
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal(btn.getAttribute("aria-pressed"), "false");

  // Deleting the source while armed must not wipe the target's own animations.
  canvas.selectElement(a);
  const bBefore = structuredClone(slide.anims.filter((x) => x.target === b));
  h.userClick(btn);
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  canvas.deleteElement(a);
  canvas.selectElement(b);
  layer.dispatchEvent({ type: "click", bubbles: true });
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.deepEqual(slide.anims.filter((x) => x.target === b), bBefore, "the target keeps its animations when the source is gone");
  assert.match(status(h), /복사할 애니메이션이 없습니다/);

  // A slide switch and a module switch both drop the armed source.
  const cEl = canvas.getElements().find((e) => e.id === c);
  canvas.selectElement(cEl.id);
  h.userClick(btn);
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  h.userClick($(h.document, "btn-add-slide"));
  await flushAsyncTurns(4);
  assert.equal(btn.getAttribute("aria-pressed"), "false", "slide switch disarms");
  const slide2 = canvas.currentSlide();
  add(canvas);
  const s2id = canvas.getElements()[0].id;
  canvas.selectElement(s2id);
  layer.dispatchEvent({ type: "click", bubbles: true });
  assert.equal((slide2.anims || []).length, 0, "the old source does not paste on the new slide");

  run(h, "anim:entrance:fade");
  h.userClick(btn);
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  switchModule(h.document, "DOC");
  await flushAsyncTurns(4);
  assert.equal(btn.getAttribute("aria-pressed"), "false", "module switch disarms");
});

test("switching slides or modules drops the animation pane draft, preview and path drawing without touching the other slide", async () => {
  const h = await openSlide("w-slide-anim-switch");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  add(canvas);
  const a = canvas.getElements()[0].id;
  const slide1 = canvas.currentSlide();
  canvas.selectElement(a);
  run(h, "anim:entrance:fade");
  const original = structuredClone(slide1.anims);

  run(h, "anim-pane");
  await flushAsyncTurns(2);
  const dlg = $(h.document, "slide-anim-dialog");
  assert.equal(dlg.open, true);
  h.userClick($(h.document, "slide-anim-list").children[0]);
  h.userClick($(h.document, "btn-slide-anim-remove"));
  assert.equal($(h.document, "slide-anim-list").children.length, 0);

  h.userClick($(h.document, "btn-add-slide"));
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false, "slide switch closes the pane");
  assert.deepEqual(slide1.anims, original, "the discarded draft was not written to the first slide");
  const slide2 = canvas.currentSlide();
  assert.notEqual(slide2, slide1);
  assert.equal((slide2.anims || []).length, 0, "the second slide starts without the first slide's draft");
  $(h.document, "btn-slide-anim-ok").click();
  assert.equal((slide2.anims || []).length, 0, "a closed pane cannot commit onto another slide");
  assert.deepEqual(slide1.anims, original);

  // A running preview stops when the active slide changes.
  h.userClick(h.document.querySelector('.slide-thumb[data-slide-idx="0"]'));
  await flushAsyncTurns(4);
  canvas.selectElement(a);
  run(h, "anim:entrance:fade");
  slide1.anims = [{ ...original[0], durationMs: 5000 }];
  run(h, "anim-preview");
  assert.ok($(h.document, "slide-stage-box").querySelector(".slide-preview-layer"), "preview is showing");
  h.userClick($(h.document, "btn-add-slide"));
  await flushAsyncTurns(4);
  assert.equal($(h.document, "slide-stage-box").querySelector(".slide-preview-layer"), null, "slide switch stops the preview");

  // A custom path being drawn on one slide is cancelled on the switch.
  h.userClick(h.document.querySelector('.slide-thumb[data-slide-idx="0"]'));
  await flushAsyncTurns(4);
  canvas.selectElement(a);
  assert.equal(run(h, "anim-path:custom"), true);
  assert.ok($(h.document, "slide-stage-box").querySelector(".slide-path-draw"), "path drawing is active");
  h.userClick($(h.document, "btn-add-slide"));
  await flushAsyncTurns(4);
  assert.equal($(h.document, "slide-stage-box").querySelector(".slide-path-draw"), null, "slide switch cancels path drawing");
  assert.equal(canvas.currentSlide().anims, undefined, "the cancelled path adds nothing to the new slide");

  // Module switch closes the pane and drops the armed copy state.
  run(h, "anim-pane");
  await flushAsyncTurns(2);
  assert.equal(dlg.open, true);
  switchModule(h.document, "DOC");
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false, "module switch closes the pane");
});

test("deck payload round-trip keeps every animation field and repairs corrupt entries; cut prunes animations as one undo step", async () => {
  const h = await openSlide("w-slide-anim-wire");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  add(canvas);
  add(canvas);
  const [a, b] = canvas.getElements().map((e) => e.id);
  const slide = canvas.currentSlide();
  const rich = [
    { target: a, class: "entrance", effect: "fly", start: "withPrevious", durationMs: 0, delayMs: 60000, direction: "top", option: 0 },
    { target: b, class: "entrance", effect: "shape", start: "afterPrevious", durationMs: 1, delayMs: 1, direction: "out", option: 2 },
    { target: b, class: "entrance", effect: "wheel", start: "onClick", durationMs: 60000, delayMs: 0, direction: "bottom", option: 8 },
    { target: b, class: "emphasis", effect: "fillColor", start: "onClick", durationMs: 700, delayMs: 200, direction: "bottom", option: 0, color: "ED7D31", sound: "chime" },
    { target: a, class: "path", effect: "motionPath", start: "onClick", durationMs: 1500, delayMs: 0, direction: "bottom", option: 0, path: "M 0 0 L 0.25 0 E", trigger: b },
  ];
  slide.anims = structuredClone(rich);
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const payload = codec.serializeDeckPayload([slide], h.document, null);
  assert.deepEqual(payload.slides[0].anims, rich, "wire keeps the fields in order");
  const back = codec.hydrateDecodedDeck(JSON.parse(JSON.stringify(payload)), () => ({}));
  assert.deepEqual(back[0].anims, rich, "hydrate restores every animation field");

  const corrupt = JSON.parse(JSON.stringify(payload));
  corrupt.slides[0].anims = [
    { target: "el-1", class: "__proto__", effect: "fade" },
    { target: "el-1", class: "constructor", effect: "fade" },
    { target: "el-1", class: "entrance", effect: "fade", start: "bogus", durationMs: "  ", delayMs: true, direction: "left", option: 3, color: "112233" },
    { target: "el-1", class: "entrance", effect: "shape", durationMs: -5, delayMs: 99999, direction: "left", color: "FFFFFF" },
    { target: "el-1", class: "emphasis", effect: "lineColor", color: "nothex", durationMs: 0 },
    { target: "el-1", class: "entrance", effect: "fade", trigger: "gone" },
  ];
  const repaired = codec.hydrateDecodedDeck(corrupt, () => ({}));
  assert.deepEqual(repaired[0].anims.map((x) => [x.class, x.effect, x.start, x.durationMs, x.delayMs, x.direction, x.option]), [
    ["entrance", "fade", "onClick", 500, 0, "bottom", 0],
    ["entrance", "shape", "onClick", 0, 60000, "in", 0],
    ["emphasis", "lineColor", "onClick", 0, 0, "bottom", 0],
  ]);
  assert.equal(repaired[0].anims[0].color, undefined);
  assert.equal(repaired[0].anims[1].color, undefined);
  assert.equal(repaired[0].anims[2].color, undefined);
  assert.equal(repaired[0].anims.every((x) => x.trigger === undefined), true);

  // Cutting an object also drops its animations and the effects triggered by it.
  slide.anims = [
    { target: a, class: "entrance", effect: "fade", start: "onClick", durationMs: 500, delayMs: 0, direction: "bottom", option: 0 },
    { target: b, class: "entrance", effect: "fly", start: "onClick", durationMs: 500, delayMs: 0, direction: "left", option: 0, trigger: a },
    { target: b, class: "emphasis", effect: "spin", start: "onClick", durationMs: 500, delayMs: 0, direction: "bottom", option: 0 },
  ];
  canvas.selectElement(a);
  const clipboard = h.host.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
  assert.equal(clipboard.cutSelected(), true);
  assert.deepEqual(canvas.getElements().map((e) => e.id), [b]);
  assert.deepEqual(slide.anims.map((x) => `${x.target}:${x.effect}`), [`${b}:spin`]);
  await undo(h);
  const restoredSlide = canvas.currentSlide();
  assert.deepEqual(canvas.getElements().map((e) => e.id), [a, b]);
  assert.equal(restoredSlide.anims.length, 3, "undo brings back the cut object and its animations");
});

test("animation docs, parity rows, weights and notices cross-reference each other", () => {
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.equal(weights["test-webui-slide-animation-contract.mjs"], 30);
  const parity = read("docs/parity/slide.md");
  for (const prefix of [
    "| 애니메이션 ▸ 미리 보기 | 미리 보기 |",
    "| 애니메이션 ▸ 애니메이션 | 나타내기·페이드·날아오기·닦아내기·확대 |",
    "| 애니메이션 ▸ 애니메이션 | 강조(회전·확대/축소·펄스·색 윤곽선·흔들기) |",
    "| 애니메이션 ▸ 애니메이션 | 끝내기(사라지기·페이드·날아가기·닦아내기·축소·도형·바퀴·분할·올라가기) |",
    "| 애니메이션 ▸ 애니메이션 | 이동 경로 |",
    "| 애니메이션 ▸ 애니메이션 | 효과 옵션 |",
    "| 애니메이션 ▸ 고급 애니메이션 | 애니메이션 창 |",
    "| 애니메이션 ▸ 고급 애니메이션 | 애니메이션 복사 |",
    "| 애니메이션 ▸ 타이밍 | 시작(클릭할 때·이전 효과와 함께·이전 효과 다음에) |",
    "| 애니메이션 ▸ 타이밍 | 재생 시간·지연 |",
    "| 애니메이션 ▸ 타이밍 | 애니메이션 순서 바꾸기(앞으로·뒤로 이동) |",
  ]) {
    const row = parity.split("\n").find((line) => line.startsWith(prefix));
    assert.ok(row, `parity row exists: ${prefix}`);
    assert.ok(row.includes("PD-899"), `${prefix} records PD-899`);
    assert.ok(row.includes("test-webui-slide-animation-contract.mjs"), `${prefix} names the contract test`);
  }
  const policy = read("docs/policy-decisions.md");
  const headings = new Set([...policy.matchAll(/^## PD-(\d+)\b/gm)].map((m) => m[1]));
  for (const prefix of [
    "| 애니메이션 ▸ 미리 보기 | 미리 보기 |",
    "| 애니메이션 ▸ 애니메이션 | 나타내기·페이드·날아오기·닦아내기·확대 |",
    "| 애니메이션 ▸ 애니메이션 | 강조(회전·확대/축소·펄스·색 윤곽선·흔들기) |",
    "| 애니메이션 ▸ 애니메이션 | 끝내기(사라지기·페이드·날아가기·닦아내기·축소·도형·바퀴·분할·올라가기) |",
    "| 애니메이션 ▸ 애니메이션 | 이동 경로 |",
    "| 애니메이션 ▸ 애니메이션 | 효과 옵션 |",
    "| 애니메이션 ▸ 고급 애니메이션 | 애니메이션 창 |",
    "| 애니메이션 ▸ 고급 애니메이션 | 애니메이션 복사 |",
    "| 애니메이션 ▸ 타이밍 | 시작(클릭할 때·이전 효과와 함께·이전 효과 다음에) |",
    "| 애니메이션 ▸ 타이밍 | 재생 시간·지연 |",
    "| 애니메이션 ▸ 타이밍 | 애니메이션 순서 바꾸기(앞으로·뒤로 이동) |",
  ]) {
    const row = parity.split("\n").find((line) => line.startsWith(prefix));
    for (const pd of new Set([...row.matchAll(/PD-(\d+)/g)].map((m) => m[1]))) {
      assert.ok(headings.has(pd), `${prefix} PD-${pd} has a policy heading`);
    }
    for (const file of row.matchAll(/ui\/([a-z0-9-]+\.js)/g)) {
      assert.ok(read("crates/consorsoffice-app/ui/" + file[1]).length > 100, `${prefix} source ui/${file[1]} exists`);
    }
  }
  const start = policy.indexOf("\n## PD-899:");
  assert.ok(start >= 0, "PD-899 policy decision exists");
  const rest = policy.slice(start + 1);
  const next = rest.indexOf("\n## PD-", 1);
  const section = next >= 0 ? rest.slice(0, next) : rest;
  assert.ok(section.startsWith("## PD-899:"), "PD-899 policy decision section");
  for (const token of [
    "slide-ext.js", "slide-show-effects.js", "slide-show-anim.js", "slide-anim.js", "slide-anim-copy.js",
    "slide-anim-path.js", "slide-clipboard.js", "slide-studio.js", "pptx_ext_write.rs", "odp_ext_write.rs",
    "test-webui-slide-animation-contract.mjs", "시각 변경 없음",
  ]) {
    assert.ok(section.includes(token), `PD-899 names ${token}`);
  }
  const support = read("docs/format-support.md");
  assert.match(support, /애니메이션\(`p:timing`, 이동 경로 `p:animMotion`, 트리거 `interactiveSeq`\)/);
  assert.match(support, /슬라이드당 효과 256·그룹 64\(중첩 8\)·애니메이션 256/);
  const notices = read("THIRD_PARTY_NOTICES.md");
  assert.ok(notices.includes("ConsorsOffice's own code is licensed under the repository LICENSE"), "notice file exists and states own code");
  for (const own of ["slide-anim.js", "slide-show-anim.js", "slide-show-effects.js", "slide-anim-copy.js", "slide-anim-path.js"]) {
    assert.equal(notices.includes(`ui/${own}`), false, `${own} is own code, not a third-party notice entry`);
  }
  for (const rel of [
    "crates/consorsoffice-app/ui/slide-ext.js", "crates/consorsoffice-app/ui/slide-show-effects.js",
    "crates/consorsoffice-app/ui/slide-show-anim.js", "crates/consorsoffice-app/ui/slide-anim.js",
    "crates/consorsoffice-app/ui/slide-anim-copy.js", "crates/consorsoffice-app/ui/slide-anim-path.js",
  ]) {
    assert.ok(read(rel).length > 1000, `${rel} present`);
  }
  assert.ok(read("crates/consorsoffice-formats/tests/format_slide/slide_ext_pd394.rs").includes("animation_effects_and_boundary_timing_survive_pptx_and_odp_round_trips"));
});
