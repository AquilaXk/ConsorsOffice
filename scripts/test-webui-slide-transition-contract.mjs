import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-896: the SLIDE transition contract: effect kinds and sides, run times, single/all scope, save/open
// round trips, module-switch state isolation and the docs/notices cross references.

const ROOT = new URL("../", import.meta.url);
const UI = (name) => fileURLToPath(new URL("crates/consorsoffice-app/ui/" + name, ROOT));
const read = (rel) => readText(fileURLToPath(new URL(rel, ROOT)));
const sorted = (list) => [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const ALL_TRANSITIONS = [
  "none", "dissolve", "fade", "push", "wipe", "split", "zoom", "blinds", "shape", "pull", "cover",
  "newsflash", "flip", "gallery", "doors", "randomBar", "checker", "comb", "clock", "wedge", "cube",
  "rotate", "window", "vortex", "ripple", "honeycomb", "flash",
  "cut", "random", "reveal", "switch", "ferris", "conveyor", "pan", "orbit", "glitter", "shred",
  "flythrough", "warp", "wheelReverse", "fallOver", "drape", "curtains", "wind", "prestige",
  "fracture", "crush", "peelOff", "pageCurl", "airplane", "origami", "morph",
];
const AXIS = ["split", "randomBar", "blinds", "checker", "comb", "doors", "window"];
const LR_ONLY = ["flip", "gallery", "reveal", "switch", "ferris", "conveyor"];
const SIDE = ["push", "wipe", "cover", "pull", "cube", "rotate", "vortex", "pan", "orbit", "glitter"];
const NO_DIRECTION = [
  "none", "fade", "zoom", "clock", "wedge", "shape", "dissolve", "newsflash", "ripple", "honeycomb", "flash",
  "cut", "random", "shred", "flythrough", "warp", "wheelReverse",
  "fallOver", "drape", "curtains", "wind", "prestige", "fracture", "crush", "peelOff", "pageCurl", "airplane", "origami", "morph",
];

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-slide-transition-contract" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

const $ = (document, id) => document.getElementById(id);
const act = (document, name) => {
  const item = document.querySelector(`#menu-bar [data-slide-act="${name}"]`);
  assert.ok(item, `missing menu item ${name}`);
  return item;
};
const deckOf = (h) => h.host.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState;

test("transition kinds, labels, sides and source lists agree and unknown kinds fall back to none", async () => {
  const h = await openSlide();
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const ext = h.host.__CONSORSOFFICE_SLIDE_EXT__;
  assert.equal(Object.keys(codec.TRANSITION_LABELS).length, 52);
  assert.deepEqual(sorted(Object.keys(codec.TRANSITION_LABELS)), sorted(ALL_TRANSITIONS));
  for (const kind of ALL_TRANSITIONS) assert.equal(codec.normalizeTransition(kind), kind, kind);
  for (const bad of ["spin", "", " fade ", "FADE", null, undefined, 0]) {
    assert.equal(codec.normalizeTransition(bad), "none", `corrupt transition ${String(bad)}`);
  }

  const ruleKinds = [...ext.TRANSITION_SIDE, ...ext.TRANSITION_AXIS, ...ext.TRANSITION_LR_ONLY, ...ext.TRANSITION_NO_DIRECTION];
  assert.equal(ruleKinds.length, 52);
  assert.deepEqual(sorted(ext.TRANSITION_SIDE), sorted(SIDE));
  assert.deepEqual(sorted(ext.TRANSITION_AXIS), sorted(AXIS));
  assert.deepEqual(sorted(ext.TRANSITION_LR_ONLY), sorted(LR_ONLY));
  assert.deepEqual(sorted(ext.TRANSITION_NO_DIRECTION), sorted(NO_DIRECTION));
  for (const kind of NO_DIRECTION) for (const dir of ["left", "right", "top", "bottom"]) {
    assert.equal(ext.transitionDirFor(kind, dir), undefined, `${kind} takes no side`);
  }
  for (const kind of LR_ONLY) {
    assert.equal(ext.transitionDirFor(kind, "left"), "left");
    assert.equal(ext.transitionDirFor(kind, "right"), "right");
    for (const bad of ["top", "bottom", "sideways"]) assert.equal(ext.transitionDirFor(kind, bad), undefined, `${kind} ${bad}`);
  }
  for (const kind of AXIS) {
    assert.equal(ext.transitionDirFor(kind, "left"), "left");
    assert.equal(ext.transitionDirFor(kind, "right"), "left", `${kind} right is the same vertical axis`);
    assert.equal(ext.transitionDirFor(kind, "top"), "top");
    assert.equal(ext.transitionDirFor(kind, "bottom"), "top", `${kind} bottom is the same horizontal axis`);
    assert.equal(ext.transitionDirFor(kind, "sideways"), undefined);
  }
  for (const kind of SIDE) for (const dir of ["left", "right", "top", "bottom"]) {
    assert.equal(ext.transitionDirFor(kind, dir), dir, `${kind} ${dir}`);
    assert.equal(ext.transitionDirFor(kind, "sideways"), undefined);
  }
  assert.equal(ext.transitionDirFor("spin", "left"), undefined, "unknown effect takes no side");

  // The visible selects and ribbon gallery expose all 52 transitions (PD-1104).
  const options = (id) => [...$(h.document, id).querySelectorAll("option")].map((o) => o.value);
  assert.deepEqual(options("slide-transition-select"), ALL_TRANSITIONS);
  assert.deepEqual(options("slide-trans-effect"), ALL_TRANSITIONS);
  assert.deepEqual(options("slide-trans-dir"), ["left", "right", "top", "bottom"]);
  assert.deepEqual(options("slide-trans-axis"), ["left", "top"]);
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="transition"]'));
  await flushAsyncTurns(4);
  assert.deepEqual(
    [...h.document.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")].map((t) => t.dataset.transition),
    ALL_TRANSITIONS,
  );

  // The file engine's transition enum spells the same 52 names.
  const rust = read("crates/consorsoffice-formats/src/rich_slide_ext/transition.rs");
  assert.match(rust, /pub const ALL: \[Self; 52\]/);
  const rustNames = [...rust.matchAll(/Self::\w+ => "([A-Za-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(sorted(rustNames), sorted(ALL_TRANSITIONS));
});

test("corrupt effect, side and run time fall back in the dialog, status, ribbon, show and preview", async () => {
  const h = await openSlide();
  const { document, host, userClick } = h;
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  let slide = canvas.currentSlide();
  const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;

  Object.assign(slide, {
    transition: "spin", transitionDir: "sideways", transitionMs: 999999, advanceAfterMs: -5, noClickAdvance: "yes",
  });
  host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.renderSlideDeck(0);
  assert.equal($(document, "slide-transition-select").value, "none");
  assert.equal($(document, "slide-meta-status").textContent, "슬라이드 1 / 1 · 전환: 없음");

  userClick(act(document, "transition-dialog"));
  assert.equal($(document, "slide-trans-dialog").open, true);
  assert.deepEqual(
    ["slide-trans-effect", "slide-trans-dir", "slide-trans-axis", "slide-trans-duration", "slide-trans-seconds"].map((id) => $(document, id).value),
    ["none", "left", "left", "", "5"],
  );
  assert.equal($(document, "slide-trans-timed").checked, false, "a negative wait is not a timed slide");
  assert.equal($(document, "slide-trans-click").checked, true, "a non-true flag does not disable click advance");

  // Applying the dialog clears every corrupt field instead of writing it back.
  userClick($(document, "btn-slide-trans-ok"));
  assert.equal(slide.transition, "none");
  assert.equal(slide.transitionDir, undefined);
  assert.equal(slide.transitionMs, undefined);
  assert.equal(slide.advanceAfterMs, undefined);
  assert.equal(slide.noClickAdvance, undefined);

  // A corrupt side injected into the dialog is coerced to the effect's valid side.
  userClick(act(document, "transition-dialog"));
  $(document, "slide-trans-effect").value = "wipe";
  $(document, "slide-trans-effect").dispatchEvent({ type: "change", target: $(document, "slide-trans-effect") });
  $(document, "slide-trans-dir").value = "sideways";
  $(document, "slide-trans-duration").value = "2";
  $(document, "slide-trans-click").checked = false;
  $(document, "slide-trans-timed").checked = true;
  $(document, "slide-trans-seconds").value = "3.5";
  userClick($(document, "btn-slide-trans-ok"));
  assert.deepEqual(
    [slide.transition, slide.transitionDir, slide.transitionMs, slide.advanceAfterMs, slide.noClickAdvance],
    ["wipe", "left", 2000, 3500, true],
  );

  // Boundaries: 0 and 60 seconds are taken, past them and non-numeric values keep the dialog open.
  for (const [text, expected] of [["0", 0], ["60", 60000]]) {
    userClick(act(document, "transition-dialog"));
    $(document, "slide-trans-duration").value = text;
    userClick($(document, "btn-slide-trans-ok"));
    assert.equal(slide.transitionMs, expected, text);
  }
  for (const bad of ["60.001", "-0.01", "abc", "Infinity"]) {
    userClick(act(document, "transition-dialog"));
    $(document, "slide-trans-duration").value = bad;
    userClick($(document, "btn-slide-trans-ok"));
    assert.equal($(document, "slide-trans-dialog").open, true, `${bad} keeps the dialog open`);
    assert.match($(document, "slide-trans-status").textContent, /0~60초/);
    assert.equal(slide.transitionMs, 60000, `${bad} leaves the slide as it was`);
    userClick(document.querySelector("#slide-trans-dialog [data-dialog-close]"));
    assert.equal($(document, "slide-trans-dialog").open, false);
  }

  // A flip only takes left/right, an axis effect only left/top, and fade stores no side.
  Object.assign(slide, { transition: "flip", transitionDir: "top" });
  userClick(act(document, "transition-dialog"));
  assert.equal($(document, "slide-trans-dir").value, "left");
  userClick($(document, "btn-slide-trans-ok"));
  assert.deepEqual([slide.transition, slide.transitionDir], ["flip", "left"]);
  userClick(act(document, "transition-dialog"));
  $(document, "slide-trans-effect").value = "split";
  $(document, "slide-trans-effect").dispatchEvent({ type: "change", target: $(document, "slide-trans-effect") });
  $(document, "slide-trans-axis").value = "top";
  userClick($(document, "btn-slide-trans-ok"));
  assert.deepEqual([slide.transition, slide.transitionDir], ["split", "top"]);
  userClick(act(document, "transition-dialog"));
  $(document, "slide-trans-dir").value = "top";
  $(document, "slide-trans-effect").value = "fade";
  $(document, "slide-trans-effect").dispatchEvent({ type: "change", target: $(document, "slide-trans-effect") });
  userClick($(document, "btn-slide-trans-ok"));
  assert.equal(slide.transition, "fade");
  assert.equal(slide.transitionDir, undefined);
  assert.equal(Object.hasOwn(slide, "transitionDir"), false);

  // Ribbon duration edits clamp 0..60, are one undo step and refresh the visible value.
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="transition"]'));
  await flushAsyncTurns(6);
  const durationInput = () => $(document, "slide-ribbon-transition-duration");
  const changeDuration = (value) => {
    durationInput().value = value;
    durationInput().dispatchEvent({ type: "change", target: durationInput() });
  };
  changeDuration("1.5");
  assert.equal(durationInput().value, "1.50");
  assert.equal(slide.transitionMs, 1500);
  changeDuration("2.5");
  assert.equal(slide.transitionMs, 2500);
  userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(6);
  assert.equal(canvas.currentSlide().transitionMs, 1500, "one undo restores the previous run time");
  userClick(studioItem(document, "studio-redo"));
  await flushAsyncTurns(6);
  assert.equal(canvas.currentSlide().transitionMs, 2500);
  slide = canvas.currentSlide();
  changeDuration("999");
  assert.equal(durationInput().value, "60.00");
  assert.equal(slide.transitionMs, 60000);
  changeDuration("-5");
  assert.equal(durationInput().value, "0.00");
  assert.equal(slide.transitionMs, 0);

  // The show frame and preview paint only a known effect, a valid side and a bounded run time.
  Object.assign(slide, { transition: "spin", transitionDir: "sideways", transitionMs: 999999 });
  userClick($(document, "btn-slide-show"));
  await flushAsyncTurns(4);
  let frame = $(document, "slide-show-frame");
  assert.equal(frame.dataset.transition, "none");
  assert.equal(frame.dataset.dir, "l");
  assert.equal(frame.style.getPropertyValue("--slide-trans-dur"), "");
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  await flushAsyncTurns(4);

  Object.assign(slide, { transition: "wipe", transitionDir: "top", transitionMs: 60000 });
  userClick($(document, "btn-slide-show"));
  await flushAsyncTurns(4);
  frame = $(document, "slide-show-frame");
  assert.deepEqual([frame.dataset.transition, frame.dataset.dir, frame.style.getPropertyValue("--slide-trans-dur")], ["wipe", "u", "60000ms"]);
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  await flushAsyncTurns(4);

  Object.assign(slide, { transition: "spin", transitionDir: "bottom", transitionMs: -1 });
  userClick(act(document, "transition-preview"));
  let layer = $(document, "slide-stage-box").querySelector(".slide-preview-layer");
  frame = layer.querySelectorAll(".slide-show-frame");
  frame = frame[frame.length - 1];
  assert.equal(frame.dataset.transition, "none", "a corrupt effect and run time fall back");
  assert.equal(frame.dataset.dir, "l");
  assert.equal(frame.style.getPropertyValue("--slide-trans-dur"), "");
  layer.dispatchEvent({ type: "click", target: layer });

  // Valid file-only kinds keep their label and are not treated as corrupt.
  Object.assign(slide, { transition: "cube", transitionDir: "bottom", transitionMs: 1200 });
  host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.renderSlideDeck(0);
  assert.equal(codec.normalizeTransition("cube"), "cube");
  assert.equal($(document, "slide-meta-status").textContent, "슬라이드 1 / 1 · 전환: 상자");
  userClick($(document, "btn-slide-show"));
  await flushAsyncTurns(4);
  frame = $(document, "slide-show-frame");
  assert.deepEqual([frame.dataset.transition, frame.dataset.dir, frame.style.getPropertyValue("--slide-trans-dur")], ["cube", "d", "1200ms"]);
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
});

test("single-slide and all-slide application keep scope, undo and side rules", async () => {
  const h = await openSlide();
  const { document, host, userClick } = h;
  let deck = deckOf(h);
  userClick($(document, "btn-add-slide"));
  userClick($(document, "btn-add-slide"));
  await flushAsyncTurns(6);
  assert.equal(deck.length, 3);
  assert.deepEqual(deck.map((s) => s.transition), ["none", "none", "none"]);

  // One slide: only the active slide changes.
  deck[1].advanceAfterMs = 7000;
  deck[1].noClickAdvance = true;
  deck[2].transitionDir = "bottom";
  userClick(document.querySelector('.slide-thumb[data-slide-idx="1"]'));
  await flushAsyncTurns(6);
  userClick(act(document, "transition-dialog"));
  $(document, "slide-trans-effect").value = "wipe";
  $(document, "slide-trans-effect").dispatchEvent({ type: "change", target: $(document, "slide-trans-effect") });
  $(document, "slide-trans-dir").value = "top";
  $(document, "slide-trans-duration").value = "1";
  userClick($(document, "btn-slide-trans-ok"));
  assert.deepEqual([deck[1].transition, deck[1].transitionDir, deck[1].transitionMs], ["wipe", "top", 1000]);
  assert.equal(deck[1].advanceAfterMs, 7000, "single-slide apply keeps the other timing");
  assert.equal(deck[1].noClickAdvance, true);
  assert.deepEqual([deck[0].transition, deck[2].transition], ["none", "none"], "other slides stay untouched");
  assert.equal(deck[2].transitionDir, "bottom", "other slides keep their unused side until they are changed");

  // All slides: one undo step restores the three distinct slide states.
  userClick(act(document, "transition-dialog"));
  $(document, "slide-trans-effect").value = "push";
  $(document, "slide-trans-effect").dispatchEvent({ type: "change", target: $(document, "slide-trans-effect") });
  $(document, "slide-trans-dir").value = "bottom";
  $(document, "slide-trans-duration").value = "2";
  userClick($(document, "btn-slide-trans-all"));
  assert.ok(deck.every((s) => s.transition === "push" && s.transitionDir === "bottom" && s.transitionMs === 2000));
  assert.equal(deck[1].advanceAfterMs, 7000, "all-slide apply leaves per-slide timing alone");
  userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(6);
  deck = deckOf(h);
  assert.deepEqual(deck.map((s) => s.transition), ["none", "wipe", "none"]);
  assert.deepEqual([deck[1].transitionDir, deck[1].transitionMs], ["top", 1000]);

  // Ribbon 모두 적용 validates the effect, the side and the duration boundaries per kind.
  const api = host.__CONSORSOFFICE_SLIDE_TRANSITION_API__;
  assert.ok(api);
  api.applyAll("flip", 1500);
  assert.ok(deck.every((s) => s.transition === "flip" && s.transitionDir === "left" && s.transitionMs === 1500));
  deck[2].transitionDir = "bottom";
  api.applyAll("split", 2000);
  assert.deepEqual(deck.map((s) => s.transitionDir), ["left", "left", "top"], "axis sides are canonical left/top");
  api.applyAll("fade", 2500);
  assert.ok(deck.every((s) => s.transition === "fade" && !Object.hasOwn(s, "transitionDir") && s.transitionMs === 2500));
  api.applyAll("spin", 999999);
  assert.ok(deck.every((s) => s.transition === "none" && !Object.hasOwn(s, "transitionDir") && s.transitionMs === 60000));
  api.applyAll("cube", -25);
  assert.ok(deck.every((s) => s.transition === "cube" && s.transitionDir === "left" && s.transitionMs === 0));
  api.applyAll("cube", Number.NaN);
  assert.ok(deck.every((s) => s.transition === "cube" && s.transitionDir === "left" && s.transitionMs === undefined));
});

test("save and open payloads round-trip every effect, side and timing and drop corrupt values", async () => {
  const h = await openSlide();
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const ext = h.host.__CONSORSOFFICE_SLIDE_EXT__;
  const makeSlide = (fields) => ({
    title: "t", lower: "", notes: "", layout: "blank", elements: [], ...fields,
  });
  const roundTrip = (slide) => {
    const wire = codec.serializeDeckPayload([slide], h.document, null);
    const back = codec.hydrateDecodedDeck({ ...wire, slides: [wire.slides[0]] }, () => ({}));
    return { wire: wire.slides[0], back: back[0] };
  };
  const dirFor = (kind) => (SIDE.includes(kind) ? "bottom" : AXIS.includes(kind) ? "top" : LR_ONLY.includes(kind) ? "right" : undefined);

  for (const [index, kind] of ALL_TRANSITIONS.entries()) {
    const dir = dirFor(kind);
    const ms = index % 3 === 0 ? 0 : index % 3 === 1 ? 250 : 60000;
    const slide = makeSlide({ transition: kind, ...(dir ? { transitionDir: dir } : {}), transitionMs: ms, advanceAfterMs: 2500, noClickAdvance: true });
    const { wire, back } = roundTrip(slide);
    assert.equal(wire.transition, kind, kind);
    assert.equal(back.transition, kind, kind);
    if (dir) {
      assert.equal(wire.transitionDir, dir, `${kind} wire side`);
      assert.equal(back.transitionDir, dir, `${kind} open side`);
    } else {
      assert.equal(Object.hasOwn(wire, "transitionDir"), false, `${kind} wire has no side`);
      assert.equal(back.transitionDir, undefined, `${kind} open has no side`);
    }
    assert.deepEqual([wire.transitionMs, back.transitionMs], [ms, ms], `${kind} run time`);
    assert.deepEqual([wire.advanceAfterMs, back.advanceAfterMs], [2500, 2500], `${kind} wait`);
    assert.deepEqual([wire.noClickAdvance, back.noClickAdvance], [true, true], `${kind} click flag`);
  }

  // Corrupt fields on save fall back to none/no side/no run time, while a huge wait is capped.
  let { wire, back } = roundTrip(makeSlide({
    transition: "spin", transitionDir: "top", transitionMs: 60001, advanceAfterMs: -5, noClickAdvance: "yes",
  }));
  assert.equal(wire.transition, "none");
  assert.equal(Object.hasOwn(wire, "transitionDir"), false);
  assert.equal(Object.hasOwn(wire, "transitionMs"), false);
  assert.equal(Object.hasOwn(wire, "advanceAfterMs"), false);
  assert.equal(Object.hasOwn(wire, "noClickAdvance"), false);
  ({ wire, back } = roundTrip(makeSlide({
    transition: "wipe", transitionDir: "sideways", transitionMs: 1.5, advanceAfterMs: 9e15, noClickAdvance: true,
  })));
  assert.equal(wire.transition, "wipe");
  assert.equal(Object.hasOwn(wire, "transitionDir"), false);
  assert.equal(Object.hasOwn(wire, "transitionMs"), false);
  assert.deepEqual([wire.advanceAfterMs, back.advanceAfterMs], [86400000, 86400000]);
  ({ wire, back } = roundTrip(makeSlide({ transition: "flip", transitionDir: "top", transitionMs: 0 })));
  assert.equal(Object.hasOwn(wire, "transitionDir"), false, "flip drops a vertical side");
  assert.equal(back.transition, "flip");
  assert.equal(back.transitionMs, 0);
  ({ wire, back } = roundTrip(makeSlide({ transition: "split", transitionDir: "right" })));
  assert.equal(wire.transitionDir, "left", "axis right folds to the left axis");
  ({ wire, back } = roundTrip(makeSlide({ transition: "fade", transitionDir: "top" })));
  assert.equal(Object.hasOwn(wire, "transitionDir"), false, "fade drops a side");
  ({ wire, back } = roundTrip(makeSlide({ transitionDir: "top" })));
  assert.equal(wire.transition, "none");
  assert.equal(Object.hasOwn(wire, "transitionDir"), false, "a missing effect drops a stale side");
  assert.equal(ext.normalize({ transition: "cube", transitionDir: "left" }, new Set()).transitionDir, "left");
  assert.equal(ext.normalize({ transition: "fade", transitionDir: "left" }, new Set()).transitionDir, undefined);

  // Opening corrupt payload fields applies the same fallbacks; unknown effects become none.
  const opened = codec.hydrateDecodedDeck({
    slides: [
      { title: "a", transition: "spin", transitionDir: "sideways", transitionMs: 1.5, advanceAfterMs: 9e15, noClickAdvance: "yes" },
      { title: "b", transition: "gallery", transitionDir: "bottom", transitionMs: 1.5 },
      { title: "c", transition: "clock", transitionDir: "top", transitionMs: 60000 },
    ],
  }, () => ({}));
  assert.equal(opened[0].transition, "none");
  assert.equal(opened[0].transitionDir, undefined);
  assert.equal(opened[0].transitionMs, undefined);
  assert.equal(opened[0].advanceAfterMs, 86400000);
  assert.equal(opened[0].noClickAdvance, undefined);
  assert.equal(opened[1].transitionDir, undefined, "gallery drops a vertical side");
  assert.equal(opened[1].transitionMs, undefined);
  assert.equal(opened[2].transitionDir, undefined, "clock takes no side");
  assert.equal(opened[2].transitionMs, 60000);
});

test("switching modules closes the dialog and keeps the slide transition state separate", async () => {
  const h = await openSlide();
  const { document, host, userClick } = h;
  userClick($(document, "btn-add-slide"));
  await flushAsyncTurns(6);
  const deck = deckOf(h);
  Object.assign(deck[0], { transition: "zoom", transitionDir: undefined, transitionMs: 1500, noClickAdvance: true });
  Object.assign(deck[1], { transition: "push", transitionDir: "top", transitionMs: 3000, noClickAdvance: false });
  host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.renderSlideDeck(0);
  await flushAsyncTurns(6);
  const docHtml = $(document, "doc-editor").innerHTML;

  // An open transition dialog with an unapplied edit does not leak across a module switch.
  userClick(act(document, "transition-dialog"));
  assert.equal($(document, "slide-trans-dialog").open, true);
  $(document, "slide-trans-effect").value = "fade";
  $(document, "slide-trans-effect").dispatchEvent({ type: "change", target: $(document, "slide-trans-effect") });
  await switchModule(document, "DOC");
  await flushAsyncTurns(8);
  assert.equal($(document, "app").dataset.module, "DOC");
  assert.equal($(document, "pane-slide").hidden, true);
  assert.equal($(document, "slide-trans-dialog").open, false, "leaving SLIDE closes its dialogs");
  assert.equal(deck[0].transition, "zoom", "an unapplied dialog edit is not written");
  assert.equal($(document, "doc-editor").innerHTML, docHtml, "DOC content is untouched");

  await switchModule(document, "SLIDE");
  await flushAsyncTurns(8);
  assert.equal($(document, "app").dataset.module, "SLIDE");
  assert.equal($(document, "pane-slide").hidden, false);
  assert.deepEqual([deck[0].transition, deck[0].transitionMs, deck[0].noClickAdvance], ["zoom", 1500, true]);
  assert.deepEqual([deck[1].transition, deck[1].transitionDir, deck[1].transitionMs], ["push", "top", 3000]);
  assert.equal($(document, "slide-meta-status").textContent, "슬라이드 1 / 2 · 전환: 나타내기");

  // Returning to SLIDE rebuilds the transition tab from the active slide, not from the old module state.
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="transition"]'));
  await flushAsyncTurns(6);
  const transitionTab = () => {
    const selected = [...document.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")]
      .filter((tile) => tile.classList.contains("selected")).map((tile) => tile.dataset.transition);
    return {
      duration: $(document, "slide-ribbon-transition-duration").value,
      click: $(document, "slide-ribbon-transition-click").checked,
      detailDisabled: document.querySelector('.eo-ribbon-transition-action[aria-label="효과 옵션"]').disabled,
      selected,
    };
  };
  assert.deepEqual(transitionTab(), { duration: "1.50", click: false, detailDisabled: false, selected: ["zoom"] })
  userClick(document.querySelector('.slide-thumb[data-slide-idx="1"]'));
  await flushAsyncTurns(8);
  assert.deepEqual(transitionTab(), { duration: "3.00", click: true, detailDisabled: false, selected: ["push"] })
  userClick(document.querySelector('.slide-thumb[data-slide-idx="0"]'));
  await flushAsyncTurns(8);
  assert.deepEqual(transitionTab(), { duration: "1.50", click: false, detailDisabled: false, selected: ["zoom"] });

  // A reopen shows the saved slide fields, not the edit from before the switch.
  userClick(act(document, "transition-dialog"));
  assert.equal($(document, "slide-trans-effect").value, "zoom");
  assert.equal($(document, "slide-trans-duration").value, "1.5");
});

test("docs, docs-site and notices cross-reference the 52 transitions and their sources", () => {
  const slideDoc = read("docs/parity/slide.md");
  const policy = read("docs/policy-decisions.md");
  const rows = slideDoc.split("\n").filter((line) => line.startsWith("| 전환 ▸ "));
  assert.equal(rows.length, 8);
  const cells = (line) => line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
  for (const row of rows) {
    const [, , , , evidence] = cells(row);
    for (const file of evidence.matchAll(/ui\/([\w.-]+\.(?:js|html|css))/g)) {
      assert.ok(fs.existsSync(UI(file[1])), `${row.slice(0, 40)}: ${file[1]} exists`);
    }
    for (const pd of evidence.matchAll(/PD-(\d+)/g)) {
      assert.match(policy, new RegExp(`^## PD-${pd[1]}\\b`, "m"), `${row.slice(0, 40)}: PD-${pd[1]} recorded`);
    }
  }
  const galleryRow = rows.find((row) => row.includes("| 갤러리("));
  assert.ok(galleryRow);
  assert.match(galleryRow, /52종/);
  assert.match(galleryRow, /p159:morph/);
  const allRow = rows.find((row) => row.includes("| 모두 적용 |"));
  assert.ok(allRow && allRow.includes("ui/ribbon-home-extras.js"), "the ribbon 모두 적용 entry is listed");

  for (const text of [read("docs/format-support.md"), read("docs/DEVELOPMENT.md"), read("docs/product-spec.md")]) {
    assert.match(text, /52종/);
  }
  const siteFiles = [
    "docs-site/src/content/docs/features/overview.mdx",
    "docs-site/src/content/docs/en/features/overview.mdx",
    "docs-site/src/content/docs/features/slide.md",
    "docs-site/src/content/docs/en/features/slide.md",
    "docs-site/src/content/docs/reference/formats.mdx",
    "docs-site/src/content/docs/en/reference/formats.mdx",
  ];
  for (const rel of siteFiles) {
    const text = read(rel);
    assert.doesNotMatch(text, /\b9 transitions\b|nine slide transitions|전환 9종|전환은 9종/, rel);
    assert.match(text, /52 (?:slide )?transitions|전환 52종|52종/, rel);
  }
  const notices = read("THIRD_PARTY_NOTICES.md");
  for (const file of ["slide-show-setup.js", "slide-show-timing.js", "slide-preview.js", "slide-ext.js"]) {
    assert.equal(notices.includes(`ui/${file}`), false, `${file} is clean-room and not attributed in the notices`);
  }
});
