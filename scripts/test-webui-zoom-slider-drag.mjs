import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// The status bar zoom slider (PD-098 status bar): dragging previews the percent at once, throttles the
// canvas zoom to one commit every 50 ms (adapted from the slider commit throttle recorded in
// THIRD_PARTY_NOTICES.md), flushes the last value on release, and keeps the percent label's width
// fixed so the slider does not move under the pointer when the value crosses 100%.

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const SHELL_CSS = readText(fileURLToPath(new URL("shell.css", UI_DIR)));
const TOOLBAR_CSS = readText(fileURLToPath(new URL("toolbar.css", UI_DIR)));

test("the zoom percent label has a fixed width and the dragging thumb has a pressed style", () => {
  assert.match(SHELL_CSS, /#status-zoom-label\s*\{[^}]*;\s*width:\s*var\(--statusbar-zoom-label-width\)/);
  assert.match(SHELL_CSS, /#status-zoom-label\s*\{[^}]*;\s*min-width:\s*var\(--statusbar-zoom-label-width\)/);
  assert.match(TOOLBAR_CSS, /\.stb-zoom-range-wrap\[data-zooming\]\s*>\s*\.statusbar-zoom-slider::-webkit-slider-thumb\s*\{[^}]*background:\s*var\(--accent-strong\)/);
});

test("dragging previews the value immediately, commits at most every 50 ms, and flushes on release", async () => {
  const { document, sandbox, advanceTimers } = await createWorkspaceHarness({ search: "?module=DOC&win=w-zoom-slider-drag" });
  await flushAsyncTurns(4);
  const slider = document.getElementById("status-zoom-slider");
  const label = document.getElementById("status-zoom-label");
  const wrap = slider.parentElement;
  const stage = document.querySelector(".canvas-stage");
  assert.equal(label.textContent, "100%");
  const initialZoom = stage.style.zoom;

  slider.dispatchEvent({ type: "pointerdown" });
  assert.equal(wrap.getAttribute("data-zooming"), "1", "the thumb shows the pressed state while dragging");

  // Moving within the 50 ms window updates the preview label at once but not the zoomed canvas.
  slider.value = "110";
  slider.dispatchEvent({ type: "input" });
  assert.equal(label.textContent, "110%", "the label previews the dragged value at once");
  assert.equal(stage.style.zoom, initialZoom, "the canvas waits for the commit interval");
  slider.value = "125";
  slider.dispatchEvent({ type: "input" });
  assert.equal(label.textContent, "125%");
  assert.equal(stage.style.zoom, initialZoom);
  advanceTimers(49);
  assert.equal(stage.style.zoom, initialZoom, "no commit before 50 ms");
  advanceTimers(1);
  assert.equal(stage.style.zoom, "125%", "the latest dragged value commits at 50 ms");
  assert.equal(slider.value, "125");

  // Further movement inside the next interval is committed by the timer, not by every input event.
  slider.value = "150";
  slider.dispatchEvent({ type: "input" });
  assert.equal(label.textContent, "150%");
  assert.equal(stage.style.zoom, "125%", "the next value waits for its interval");
  advanceTimers(50);
  assert.equal(stage.style.zoom, "150%");
  assert.equal(slider.value, "150");

  // Release flushes a pending value immediately and removes the pressed state.
  slider.value = "175";
  slider.dispatchEvent({ type: "input" });
  assert.equal(label.textContent, "175%");
  assert.equal(stage.style.zoom, "150%");
  sandbox.dispatchWindowEvent("pointerup");
  assert.equal(stage.style.zoom, "175%", "pointerup flushes the pending drag value");
  assert.equal(label.textContent, "175%");
  assert.equal(wrap.getAttribute("data-zooming"), null, "the pressed state clears on release");
  advanceTimers(100);
  assert.equal(stage.style.zoom, "175%", "no stale timer commit follows the flush");

  // The change after a release does not apply the value twice or leave a timer behind.
  slider.dispatchEvent({ type: "change" });
  slider.dispatchEvent({ type: "input" });
  assert.equal(stage.style.zoom, "175%");
});

test("programmatic slider input and keyboard zoom still apply immediately without dragging", async () => {
  const { document, sandbox } = await createWorkspaceHarness({ search: "?module=DOC&win=w-zoom-slider-keys" });
  await flushAsyncTurns(4);
  const slider = document.getElementById("status-zoom-slider");
  const label = document.getElementById("status-zoom-label");
  const stage = document.querySelector(".canvas-stage");
  slider.value = "135";
  slider.dispatchEvent({ type: "input" });
  assert.equal(label.textContent, "135%");
  assert.equal(stage.style.zoom, "135%");
  const sendKey = (key) => !slider.dispatchEvent({ type: "keydown", key, target: slider });
  assert.equal(sendKey("PageUp"), true);
  assert.equal(label.textContent, "145%");
  assert.equal(stage.style.zoom, "145%");
  assert.equal(sendKey("Home"), true);
  assert.equal(label.textContent, "50%");
  assert.equal(slider.value, "50");

  // A short click on the track (pointerdown, input, pointerup) applies the clicked value at once.
  slider.dispatchEvent({ type: "pointerdown" });
  slider.value = "105";
  slider.dispatchEvent({ type: "input" });
  assert.equal(label.textContent, "105%");
  assert.equal(stage.style.zoom, "50%");
  sandbox.dispatchWindowEvent("pointerup");
  assert.equal(stage.style.zoom, "105%");
});

test("sheet and board slider ranges and step stay unchanged while dragging stays responsive", async () => {
  for (const [module, min, max, next] of [["SHEET", "10", "400", "140"], ["BOARD", "25", "400", "300"]]) {
    const { document, host, sandbox, advanceTimers } = await createWorkspaceHarness({ search: `?module=${module}&win=w-zoom-range-${module}` });
    await flushAsyncTurns(6);
    const slider = document.getElementById("status-zoom-slider");
    assert.equal(slider.min, min);
    assert.equal(slider.max, max);
    assert.equal(slider.getAttribute("step") ?? slider.step, "5");
    const label = document.getElementById("status-zoom-label");
    slider.dispatchEvent({ type: "pointerdown" });
    slider.value = next;
    slider.dispatchEvent({ type: "input" });
    assert.equal(label.textContent, `${next}%`);
    assert.equal(host.__CONSORSOFFICE_ZOOM__.current(), 100, "the preview leaves the applied zoom at 100% until the commit interval");
    advanceTimers(50);
    assert.equal(host.__CONSORSOFFICE_ZOOM__.current(), Number(next));
    sandbox.dispatchWindowEvent("pointerup");
  }
});
