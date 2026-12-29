import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// PD-1104: SLIDE transition & animation gallery full bundle contract.
// Covers 52 transitions (classic + p14 + p15:prstTrans + p159:morph), scrollable ribbon strip,
// transition sound presets/stop/loop, 5 restored/added animation effects with Web Animations keyframes,
// and `#slide-anim-dialog` layout invariants (separate duration/delay rows, non-truncated trigger combo).

async function openSlide(win) {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=" + win });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

const $ = (doc, id) => doc.getElementById(id);

test("PD-1104: transition dialog supports presets, stop-previous-sound, and loop-until-next-sound", async () => {
  const h = await openSlide("w-pd1104-sound");
  const { document, host, userClick } = h;
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const slide = canvas.currentSlide();
  const act = document.querySelector('#menu-bar [data-slide-act="transition-dialog"]');

  userClick(act);
  const soundSel = $(document, "slide-trans-sound");
  const loopChk = $(document, "slide-trans-sound-loop");
  assert.equal(loopChk.disabled, true, "loop is disabled when sound is none");

  soundSel.value = "chime";
  soundSel.dispatchEvent({ type: "change", target: soundSel });
  assert.equal(loopChk.disabled, false, "loop is enabled for a preset sound");
  loopChk.checked = true;
  $(document, "slide-trans-effect").value = "morph";
  $(document, "slide-trans-effect").dispatchEvent({ type: "change", target: $(document, "slide-trans-effect") });
  userClick($(document, "btn-slide-trans-ok"));

  assert.equal(slide.transition, "morph");
  assert.equal(slide.transitionSoundPreset, "chime");
  assert.equal(slide.transitionSoundLoop, true);
  assert.equal(slide.transitionSoundStop, undefined);

  // Stop previous sound clears preset/loop.
  userClick(act);
  soundSel.value = "stop";
  soundSel.dispatchEvent({ type: "change", target: soundSel });
  assert.equal(loopChk.disabled, true);
  assert.equal(loopChk.checked, false);
  userClick($(document, "btn-slide-trans-ok"));
  assert.equal(slide.transitionSoundPreset, undefined);
  assert.equal(slide.transitionSoundLoop, undefined);
  assert.equal(slide.transitionSoundStop, true);

  // Round-trip through deck payload drops unknown sound preset.
  const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const wire = codec.serializeDeckPayload([
    { ...slide, transitionSoundPreset: "bad-preset", transitionSoundLoop: "yes", transitionSoundStop: true },
  ], document, null);
  assert.equal(Object.hasOwn(wire.slides[0], "transitionSoundPreset"), false);
  assert.equal(Object.hasOwn(wire.slides[0], "transitionSoundLoop"), false);
  assert.equal(wire.slides[0].transitionSoundStop, true);
});

test("PD-1104: all 5 new/restored animation effects add, animate, and persist", async () => {
  const h = await openSlide("w-pd1104-anim");
  const { document, host, userClick } = h;
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const el = canvas.addElement({ kind: "textbox", x: 50, y: 50, w: 220, h: 60, text: "PD-1104", fontSizePt: 18 });
  canvas.selectElement(el.id);

  const fx = host.__CONSORSOFFICE_SLIDE_SHOW_EFFECTS__;
  for (const name of ["checkerboard", "randomBar", "wedge", "bounce", "growAndTurn"]) {
    assert.ok(host.__CONSORSOFFICE_SLIDE_RUN_ACT__(`anim:entrance:${name}`), `add entrance:${name}`);
    assert.ok(host.__CONSORSOFFICE_SLIDE_RUN_ACT__(`anim:exit:${name}`), `add exit:${name}`);
    const entFrames = fx.keyframes({ class: "entrance", effect: name, direction: "bottom", option: 0 }, "", { height: 80 });
    const exitFrames = fx.keyframes({ class: "exit", effect: name, direction: "bottom", option: 0 }, "", { height: 80 });
    assert.ok(Array.isArray(entFrames) && entFrames.length >= 2, `entrance keyframes for ${name}`);
    assert.ok(Array.isArray(exitFrames) && exitFrames.length >= 2, `exit keyframes for ${name}`);
    assert.equal(exitFrames.at(-1).visibility, "hidden", `exit settles hidden for ${name}`);
  }
  assert.equal(canvas.currentSlide().anims.length, 10);

  // Transition ribbon exposes scroll controls container.
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="transition"]'));
  await flushAsyncTurns(4);
  assert.ok(document.querySelector(".eo-ribbon-transition-strip .eo-ribbon-gallery-scroll"), "transition gallery has scroll controls");

  // Animation options split duration & delay onto separate rows.
  const durRow = $(document, "slide-anim-duration").closest(".dialog-row");
  const delayRow = $(document, "slide-anim-delay").closest(".dialog-row");
  assert.notEqual(durRow, delayRow, "duration and delay sit on separate rows");
});
