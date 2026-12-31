import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";

// PD-1149: SHEET·SLIDE 옵션 ▸ 빠른 실행 도구 모음 탭의 2열 편집기·표시 위치(리본 위/아래)·
// 실시간 제목 표시줄 리본 반영·취소 드래프트 폐기·fail-closed 영속화.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const byId = (h, id) => h.document.getElementById(id);
const DEFAULT_QUICK = ["new", "open", "save", "undo", "redo", "print"];

async function openMod(mod, extra = {}) {
  const h = await createWorkspaceHarness(extra);
  switchModule(h.document, mod);
  await flushAsyncTurns(8);
  return h;
}

async function openOptions(h, mod, tab = "quick") {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(5);
  const dialogId = mod === "SHEET" ? "sheet-options-dialog" : "slide-options-dialog";
  const attr = mod === "SHEET" ? "data-sheet-opt-tab" : "data-slide-opt-tab";
  const tabBtn = h.document.querySelector(`#${dialogId} [${attr}="${tab}"]`);
  assert.ok(tabBtn, `${dialogId} ${tab} tab exists`);
  h.userClick(tabBtn);
  await flushAsyncTurns(4);
  return dialogId;
}

function setChecked(el, value) {
  el.checked = value;
  el.dispatchEvent({ type: "change", bubbles: true });
}

function activeKeys(h, prefix) {
  return [...byId(h, `${prefix}-quick-commands`).querySelectorAll("[data-quick-cmd-key]")].map((el) => el.dataset.quickCmdKey);
}

function visibleQuickKeys(h) {
  const group = h.document.querySelector(".eo-titlebar-quick");
  return [...group.querySelectorAll("[data-eo-quick]")].filter((btn) => !btn.hidden).map((btn) => btn.dataset.eoQuick);
}

test("PD-1149 SHEET and SLIDE quick tab matches capture structure with left nav, 2-column editor, position controls, and 취소->확인 footer", async () => {
  for (const [mod, dialogId, prefix, expectedTabs] of [
    ["SHEET", "sheet-options-dialog", "sheet-opt", ["일반", "수식", "데이터", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음", "추가 기능"]],
    ["SLIDE", "slide-options-dialog", "slide-opt", ["일반", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음", "추가 기능"]],
  ]) {
    const h = await openMod(mod);
    await openOptions(h, mod, "quick");
    const dlg = byId(h, dialogId);
    assert.equal(dlg.open, true);
    assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim()), expectedTabs, `${mod} left navigation order`);
    assert.deepEqual([...dlg.querySelectorAll(".dialog-footer button")].map((b) => b.textContent.trim()), ["취소", "확인"], `${mod} footer order`);

    const panel = dlg.querySelector(`[data-${mod.toLowerCase()}-opt-panel="quick"]`);
    assert.ok(panel && !panel.hidden, `${mod} quick panel visible`);
    assert.equal(panel.querySelector("legend").textContent.trim(), "빠른 실행 도구 모음 사용자 지정");
    assert.deepEqual([...panel.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim()), [
      "명령 선택",
      "빠른 실행 도구 모음",
      "빠른 실행 도구 모음 표시 위치",
    ]);
    assert.deepEqual([...panel.querySelectorAll(".doc-opt-qat-col > .dialog-label")].map((el) => el.textContent.trim()), [
      "명령 선택",
      "빠른 실행 도구 모음",
    ]);
    assert.equal(byId(h, `btn-${prefix}-quick-add`).textContent.trim(), "추가");
    assert.equal(byId(h, `btn-${prefix}-quick-remove`).textContent.trim(), "제거");
    assert.equal(byId(h, `btn-${prefix}-quick-reset`).textContent.trim(), "원래대로");
    assert.equal(panel.querySelector(".doc-opt-footer-bar .dialog-checkbox span").textContent.trim(), "빠른 실행 도구 모음 표시");
    assert.deepEqual([...panel.querySelectorAll('input[type="radio"]')].map((el) => el.closest("label").textContent.trim()), ["리본 위", "리본 아래"]);
    assert.equal(byId(h, `${prefix}-quick-pos-above`).checked, true);
    assert.equal(byId(h, `${prefix}-quick-show`).checked, true);

    assert.deepEqual(activeKeys(h, prefix), DEFAULT_QUICK, `${mod} default active commands`);
    assert.deepEqual(
      [...byId(h, `${prefix}-quick-available`).querySelectorAll("[data-quick-cmd-key]")].map((el) => el.dataset.quickCmdKey),
      ["new", "open", "save", "undo", "redo", "print", "cut", "copy", "paste", "find", "table", "comment"],
      `${mod} available commands`,
    );
    assert.ok(byId(h, `${prefix}-quick-available`).querySelector('[data-quick-cmd-key="save"] svg'), "command icon rendered");
    assert.equal(byId(h, `btn-${prefix}-quick-add`).disabled, false, "first available command can be added");
    assert.equal(byId(h, `btn-${prefix}-quick-remove`).disabled, false);
    h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
    await flushAsyncTurns(3);
  }
});

test("PD-1149 SHEET end-to-end: add/remove/reorder, show toggle, below ribbon placement, live update, cancel discard, reset, persistence", async () => {
  const storage = createMemoryStorage();
  const h = await openMod("SHEET", { localStorage: storage });
  await openOptions(h, "SHEET", "quick");

  // Remove 인쇄 from active list.
  h.userClick(h.document.querySelector('#sheet-opt-quick-commands [data-quick-cmd-key="print"]'));
  h.userClick(byId(h, "btn-sheet-opt-quick-remove"));
  assert.deepEqual(activeKeys(h, "sheet-opt"), ["new", "open", "save", "undo", "redo"]);

  // Add 잘라내기 then move it up one step.
  h.userClick(h.document.querySelector('#sheet-opt-quick-available [data-quick-cmd-key="cut"]'));
  h.userClick(byId(h, "btn-sheet-opt-quick-add"));
  assert.deepEqual(activeKeys(h, "sheet-opt"), ["new", "open", "save", "undo", "redo", "cut"]);
  h.userClick(h.document.querySelector('#sheet-opt-quick-commands [data-quick-cmd-key="cut"]'));
  h.userClick(byId(h, "btn-sheet-opt-quick-up"));
  assert.deepEqual(activeKeys(h, "sheet-opt"), ["new", "open", "save", "undo", "cut", "redo"]);
  assert.equal(byId(h, "btn-sheet-opt-quick-remove").disabled, false);

  // Move QAT below the ribbon and hide it, then confirm.
  setChecked(byId(h, "sheet-opt-quick-pos-below"), true);
  setChecked(byId(h, "sheet-opt-quick-show"), false);
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(6);

  const api = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.deepEqual(api.sheetQuickCommands(), ["new", "open", "save", "undo", "cut", "redo"]);
  assert.deepEqual(api.sheetHiddenQuickCommands(), ["print"]);
  assert.equal(api.sheetShowQuickToolbar(), false);
  assert.equal(api.sheetQuickToolbarPosition(), "below");
  const stored = JSON.parse(storage.getItem("consorsoffice.sheet-options"));
  assert.deepEqual(stored.quickCommands, ["new", "open", "save", "undo", "cut", "redo"]);
  assert.deepEqual(stored.hiddenQuickCommands, ["print"]);
  assert.equal(stored.showQuickToolbar, false);
  assert.equal(stored.quickToolbarPosition, "below");

  // Live hidden group and below strip (placed under the home ribbon toolbar).
  let group = h.document.querySelector(".eo-titlebar-quick");
  assert.equal(group.hidden, true, "QAT group hidden live");
  const strip = byId(h, "eo-qat-below");
  assert.ok(strip, "below strip exists");
  assert.equal(strip.hidden, true, "below strip hidden with QAT");
  {
    const kids = [...strip.parentElement.children];
    assert.equal(kids[kids.indexOf(strip) - 1]?.id, "icon-toolbar", "below strip sits under home ribbon");
  }

  // Reopen: change draft away from saved, then Cancel -> draft discarded.
  await openOptions(h, "SHEET", "quick");
  h.userClick(byId(h, "btn-sheet-opt-quick-reset"));
  assert.deepEqual(activeKeys(h, "sheet-opt"), DEFAULT_QUICK);
  assert.equal(byId(h, "sheet-opt-quick-show").checked, true);
  assert.equal(byId(h, "sheet-opt-quick-pos-above").checked, true);
  h.userClick(h.document.querySelector("#sheet-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.deepEqual(api.sheetQuickCommands(), ["new", "open", "save", "undo", "cut", "redo"], "Cancel keeps saved QAT");

  // Reopen: show above with saved order -> live group visible in titlebar in order.
  await openOptions(h, "SHEET", "quick");
  setChecked(byId(h, "sheet-opt-quick-show"), true);
  setChecked(byId(h, "sheet-opt-quick-pos-above"), true);
  setChecked(byId(h, "sheet-opt-quick-pos-below"), false);
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "eo-qat-below"), null, "titlebar placement removes below strip");
  group = h.document.querySelector(".eo-titlebar-quick");
  assert.equal(group.hidden, false);
  assert.equal(group.closest("#eo-titlebar")?.id, "eo-titlebar");
  assert.deepEqual(visibleQuickKeys(h), ["new", "open", "save", "undo", "cut", "redo"]);
  assert.equal(api.sheetShowQuickToolbar(), true);
  assert.equal(api.sheetQuickToolbarPosition(), "above");

  // Reload with same storage -> settings persist and apply on boot.
  const h2 = await openMod("SHEET", { localStorage: storage });
  assert.deepEqual(visibleQuickKeys(h2), ["new", "open", "save", "undo", "cut", "redo"]);
});

test("PD-1149 SLIDE end-to-end: below placement under home ribbon, reset defaults, and reload persistence", async () => {
  const storage = createMemoryStorage();
  const h = await openMod("SLIDE", { localStorage: storage });
  await openOptions(h, "SLIDE", "quick");
  h.userClick(h.document.querySelector('#slide-opt-quick-commands [data-quick-cmd-key="print"]'));
  h.userClick(byId(h, "btn-slide-opt-quick-remove"));
  h.userClick(h.document.querySelector('#slide-opt-quick-available [data-quick-cmd-key="comment"]'));
  h.userClick(byId(h, "btn-slide-opt-quick-add"));
  setChecked(byId(h, "slide-opt-quick-pos-below"), true);
  h.userClick(byId(h, "btn-slide-opt-ok"));
  await flushAsyncTurns(6);

  const api = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.deepEqual(api.slideQuickCommands(), ["new", "open", "save", "undo", "redo", "comment"]);
  assert.equal(api.slideQuickToolbarPosition(), "below");
  const strip = byId(h, "eo-qat-below");
  assert.ok(strip && !strip.hidden, "SLIDE below QAT strip visible");
  assert.equal(strip.parentElement?.id, "pane-slide", "below strip is a full-width pane row");
  {
    const kids = [...strip.parentElement.children];
    assert.equal(kids[kids.indexOf(strip) - 1]?.id, "slide-toolbar", "below strip sits under SLIDE home ribbon");
  }
  assert.deepEqual(visibleQuickKeys(h), ["new", "open", "save", "undo", "redo", "comment"]);

  // Reload -> persisted below placement.
  const h2 = await openMod("SLIDE", { localStorage: storage });
  const strip2 = byId(h2, "eo-qat-below");
  assert.ok(strip2 && !strip2.hidden, "below placement survives reload");
  assert.deepEqual(visibleQuickKeys(h2), ["new", "open", "save", "undo", "redo", "comment"]);

  // Reset in dialog and confirm -> defaults restored and above.
  await openOptions(h2, "SLIDE", "quick");
  h2.userClick(byId(h2, "btn-slide-opt-quick-reset"));
  h2.userClick(byId(h2, "btn-slide-opt-ok"));
  await flushAsyncTurns(6);
  const api2 = h2.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.deepEqual(api2.slideQuickCommands(), DEFAULT_QUICK);
  assert.equal(api2.slideQuickToolbarPosition(), "above");
  assert.equal(byId(h2, "eo-qat-below"), null);
  assert.deepEqual(visibleQuickKeys(h2), DEFAULT_QUICK);
});

test("PD-1149 corrupt or hostile localStorage quick fields fail closed to bounded defaults", () => {
  const storage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({
      showQuickToolbar: "yes",
      quickToolbarPosition: "left",
      quickCommands: ["save", "evil", 42, "save", "undo", "__proto__", "constructor"],
      hiddenQuickCommands: ["print"],
    }),
    "consorsoffice.slide-options": JSON.stringify({
      showQuickToolbar: false,
      quickToolbarPosition: "below",
      hiddenQuickCommands: ["redo", "bogus"],
    }),
  });
  const env = { localStorage: storage };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js"), env);
  const api = env.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(api.sheetShowQuickToolbar(), true);
  assert.equal(api.sheetQuickToolbarPosition(), "above");
  assert.deepEqual(api.sheetQuickCommands(), ["save", "undo"]);
  assert.deepEqual(api.sheetHiddenQuickCommands(), ["new", "open", "redo", "print"]);
  assert.equal(api.slideShowQuickToolbar(), false);
  assert.equal(api.slideQuickToolbarPosition(), "below");
  assert.deepEqual(api.slideQuickCommands(), ["new", "open", "save", "undo", "print"]);
  assert.deepEqual(api.slideHiddenQuickCommands(), ["redo"]);
});
