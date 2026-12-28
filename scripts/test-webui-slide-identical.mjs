import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

const SLIDE_SEARCH = "?module=SLIDE&win=w-slide-identical";

async function openSlide() {
  const harness = await createWorkspaceHarness({ search: SLIDE_SEARCH });
  await flushAsyncTurns(10);
  return harness;
}

const tab = (document, userClick, key) => userClick(document.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${key}"]`));

test("SLIDE identical chrome: home clipboard menus, 39 shapes and selection insertion", async () => {
  const { document, userClick, host } = await openSlide();
  const clip = document.querySelector("#slide-toolbar .eo-home-clipboard");
  assert.ok(clip.querySelector(".eo-home-clipboard-arrow"), "paste options caret");
  assert.equal(clip.querySelectorAll(".eo-home-split-arrow").length, 2, "copy and format painter carets");
  const gallery = document.querySelector(".eo-shape-gallery");
  const tiles = [...gallery.querySelectorAll(".eo-shape-tile")];
  assert.equal(tiles.length, 39, "39 shape tiles");
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const before = canvas.getElements().length;
  userClick(tiles.find((tile) => tile.dataset.shape === "chevron"));
  await flushAsyncTurns(8);
  assert.equal(canvas.getElements().length, before + 1, "shape tile inserts a shape");
  assert.ok(canvas.getSelectedIds().length >= 1, "inserted shape is selected");
});

test("SLIDE identical chrome: transition gallery exposes 52 effects, timing and click option", async () => {
  const { document, userClick, host } = await openSlide();
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  tab(document, userClick, "transition");
  await flushAsyncTurns(6);
  const tiles = [...document.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")];
  assert.equal(tiles.length, 52);
  assert.deepEqual(tiles.slice(0, 15).map((tile) => tile.dataset.transition), [
    "none", "dissolve", "fade", "push", "wipe", "split", "zoom", "blinds",
    "shape", "pull", "cover", "newsflash", "flip", "gallery", "doors",
  ]);
  assert.ok(tiles.some((tile) => tile.dataset.transition === "morph"));
  assert.ok(tiles.some((tile) => tile.dataset.transition === "pageCurl"));
  assert.equal(document.querySelector('.eo-ribbon-transition-action[aria-label="효과 옵션"]').disabled, true, "effect options disabled before selecting an effect");
  userClick(tiles.find((tile) => tile.dataset.transition === "push"));
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().transition, "push");
  assert.equal(document.querySelector('.eo-ribbon-transition-action[aria-label="효과 옵션"]').disabled, false, "effect options enabled after selecting an effect");
  const click = document.getElementById("slide-ribbon-transition-click");
  assert.equal(click.checked, true);
  click.checked = false;
  click.dispatchEvent({ type: "change", target: click, bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().noClickAdvance, true, "click advance checkbox toggles slide.noClickAdvance");
  const duration = document.getElementById("slide-ribbon-transition-duration");
  duration.value = "2";
  duration.dispatchEvent({ type: "change", target: duration, bubbles: true });
  assert.equal(canvas.currentSlide().transitionMs, 2000);
});

test("SLIDE identical chrome: empty deck clipboard commands and slideshow tab matches four commands", async () => {
  const { document, userClick } = await openSlide();
  const cut = document.querySelector('#slide-toolbar [data-studio-cmd="clip-cut"]');
  const copy = document.querySelector('#slide-toolbar [data-studio-cmd="clip-copy"]');
  assert.ok(cut && copy, "cut and copy buttons exist");
  tab(document, userClick, "slideshow");
  await flushAsyncTurns(6);
  const body = document.getElementById("eo-ribbon-tab-body");
  const labels = [...body.querySelectorAll("button")].map((btn) => `${btn.getAttribute("aria-label") || ""} ${btn.textContent}`.replace(/\s+/g, " "));
  for (const label of ["처음부터", "현재 슬라이드부터", "발표자 도구", "현재 슬라이드 숨기기"]) assert.ok(labels.some((text) => text.includes(label)), label);
  for (const gone of ["슬라이드 쇼 설정", "레이저 포인터"]) assert.ok(!labels.some((text) => text.includes(gone)), `${gone} removed`);
  tab(document, userClick, "animation");
  await flushAsyncTurns(6);
  assert.equal(document.querySelectorAll(".eo-ribbon-animation-gallery .eo-ribbon-gallery-tile").length, 18);
});

test("SLIDE identical chrome: home inline menus close on Escape, toolbar scroll, and tab switch, and clamp inside viewport", async () => {
  const { document, userClick, host } = await openSlide();
  const addArrow = document.querySelector(".eo-home-add-slide-arrow");
  const addMenu = document.querySelector(".eo-home-add-slide-menu");
  assert.ok(addArrow && addMenu, "add-slide split trigger and menu exist");

  // 1. Escape closes open popup and resets aria-expanded
  userClick(addArrow);
  assert.equal(addMenu.hidden, false);
  assert.equal(addArrow.getAttribute("aria-expanded"), "true");
  document.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(addMenu.hidden, true, "Escape closes add-slide menu");
  assert.equal(addArrow.getAttribute("aria-expanded"), "false");

  // 2. Horizontal scroll on toolbar viewport closes open popup
  userClick(addArrow);
  assert.equal(addMenu.hidden, false);
  const viewport = document.querySelector("#slide-toolbar .tb-scroll-viewport");
  assert.ok(viewport, "slide toolbar scroll viewport exists");
  viewport.dispatchEvent({ type: "scroll", target: viewport });
  assert.equal(addMenu.hidden, true, "toolbar scroll closes add-slide menu");

  // 3. Switching tabs closes open popup so returning to home does not zombie-reopen it
  userClick(addArrow);
  assert.equal(addMenu.hidden, false);
  tab(document, userClick, "insert");
  await flushAsyncTurns(4);
  assert.equal(addMenu.hidden, true, "tab switch closes add-slide menu");
  tab(document, userClick, "home");
  await flushAsyncTurns(4);
  assert.equal(addMenu.hidden, true, "returning to home keeps add-slide menu closed");

  // 4. Right-edge viewport clamping on narrow window
  const alignBtn = document.querySelector('#slide-style-bar .eo-home-labeled-btn[aria-label="텍스트 맞춤"]');
  const alignMenu = alignBtn?.parentNode?.querySelector?.(".eo-home-inline-menu");
  assert.ok(alignBtn && alignMenu, "text-align trigger and menu exist");
  host.innerWidth = 920;
  alignBtn.getBoundingClientRect = () => ({ left: 871, right: 956, top: 74, bottom: 98, width: 85, height: 24 });
  alignMenu.getBoundingClientRect = () => ({ left: 0, right: 120, top: 0, bottom: 78, width: 120, height: 78 });
  userClick(alignBtn);
  assert.equal(alignMenu.hidden, false);
  const clampedLeft = Number.parseInt(alignMenu.style.left, 10);
  assert.ok(clampedLeft + 120 <= 916, `expected clamped menu right <= 916, got left=${clampedLeft}`);
  document.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(alignMenu.hidden, true);
});
