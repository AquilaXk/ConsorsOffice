import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { commandItem, createMemoryStorage, switchModule } from "./test-support/modules.mjs";

// SHEET·SLIDE display options (PD-1170): the View ribbon/menu toggles persist through the app options
// (`consorsoffice.slide-options` for smart guides; per-sheet view state for headings and formulas) and
// the options dialog shows the stored choice.

async function openSlide(storage, win) {
  const h = await createWorkspaceHarness({ localStorage: storage, search: `?module=SLIDE&win=w-display-${win}` });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(8);
  return h;
}

async function openViewTab(h) {
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="view"]'));
  await flushAsyncTurns(8);
}

test("SLIDE smart guides persist through the View menu, ribbon check, and options storage (PD-1170)", async () => {
  const storage = createMemoryStorage();
  const first = await openSlide(storage, "a");
  const canvas = first.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const options = first.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(canvas.isSnapEnabled(), true);
  first.userClick(commandItem(first.document, "slide-mod-snap"));
  await flushAsyncTurns(4);
  assert.equal(canvas.isSnapEnabled(), false, "the menu command turns smart guides off");
  assert.equal(options.slideSnapToGuides(), false);
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.slide-options")).snapToGuides, false);

  // A later window reads the stored choice and starts with the same display.
  const second = await openSlide(storage, "b");
  assert.equal(second.host.__CONSORSOFFICE_SLIDE_CANVAS__.isSnapEnabled(), false);
  await openViewTab(second);
  const check = second.document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="slide-smart"]');
  assert.ok(check, "SLIDE 보기 탭 스마트 가이드 체크");
  assert.equal(check.checked, false);
  check.checked = true;
  check.dispatchEvent({ type: "change", target: check, bubbles: true });
  await flushAsyncTurns(8);
  assert.equal(second.host.__CONSORSOFFICE_SLIDE_CANVAS__.isSnapEnabled(), true);
  assert.equal(JSON.parse(storage.getItem("consorsoffice.slide-options")).snapToGuides, true);

  // The options dialog shows the stored value and applying it keeps the display in step.
  second.userClick(second.document.querySelector('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]'));
  await flushAsyncTurns(8);
  const dialog = second.document.getElementById("slide-options-dialog");
  assert.equal(dialog.open, true);
  assert.equal(second.document.getElementById("slide-opt-snap").checked, true);
  second.document.getElementById("slide-opt-snap").checked = false;
  second.userClick(second.document.getElementById("btn-slide-opt-ok"));
  await flushAsyncTurns(8);
  assert.equal(second.host.__CONSORSOFFICE_SLIDE_CANVAS__.isSnapEnabled(), false);
  assert.equal(JSON.parse(storage.getItem("consorsoffice.slide-options")).snapToGuides, false);
});
