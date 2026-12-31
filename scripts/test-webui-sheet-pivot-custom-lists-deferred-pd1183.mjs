import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// PD-1183: the global custom list dialog opened from the SHEET options screen stages its edits
// and only persists them when the parent options dialog confirms; cancelling the parent discards
// the staged draft. The pivot dialog's workbook list save stays immediate, and list priority
// remains workbook → global → built-in.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (h, id) => h.document.getElementById(id);
const customRows = (h) => [...h.document.querySelectorAll("#sheet-custom-lists-list .sheet-custom-row")];

const globalOptions = (lists) =>
  createMemoryStorage({ "consorsoffice.sheet-options": JSON.stringify({ customLists: lists }) });

async function openSheet(extra = {}) {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({
    transformHtml: demoHtml,
    testIpc: async (command, payload) => offline[command](payload),
    localStorage,
  });
  h.localStorage = localStorage;
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  return h;
}

async function openOptionsAdvanced(h) {
  const item = h.document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]');
  assert.ok(item);
  h.userClick(item);
  await flushAsyncTurns(6);
  h.userClick(h.document.querySelector('#sheet-options-dialog [data-sheet-opt-tab="advanced"]'));
  await flushAsyncTurns(4);
  return byId(h, "sheet-options-dialog");
}

async function openGlobalLists(h) {
  h.userClick(byId(h, "btn-sheet-opt-edit-custom-lists"));
  await flushAsyncTurns(6);
  const dlg = byId(h, "sheet-custom-lists-dialog");
  assert.equal(dlg.open, true);
  return dlg;
}

async function confirmNestedList(h, dlg, editorText) {
  const editor = byId(h, "sheet-custom-lists-items");
  editor.value = editorText;
  editor.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-ok"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);
}

test("PD-1183 options screen global list edits persist only on parent confirm", async () => {
  const storage = globalOptions([["가", "나"]]);
  const h = await openSheet({ localStorage: storage });
  const options = await openOptionsAdvanced(h);
  const custom = await openGlobalLists(h);
  h.userClick(customRows(h)[6]);
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-add"));
  await flushAsyncTurns(2);
  await confirmNestedList(h, custom, "다\n라");

  assert.equal(options.open, true, "options dialog remains open under the list dialog");
  assert.deepEqual(
    h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(),
    [["가", "나"]],
    "confirming the nested list dialog does not persist before the parent options confirm"
  );
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.sheet-options")).customLists, [["가", "나"]]);

  // Reopening the list dialog shows the staged draft, and cancelling the nested dialog keeps it.
  const again = await openGlobalLists(h);
  assert.equal(customRows(h).length, 8);
  assert.equal(customRows(h)[7].textContent, "다, 라");
  h.userClick(again.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.equal(again.open, false);
  assert.equal(options.open, true);

  // Parent confirm persists the staged lists together with the other options.
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(10);
  assert.equal(options.open, false);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [
    ["가", "나"],
    ["다", "라"],
  ]);
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.sheet-options")).customLists, [
    ["가", "나"],
    ["다", "라"],
  ]);
});

test("PD-1183 cancelling the options dialog discards staged global list edits", async () => {
  const storage = globalOptions([["가", "나"]]);
  const h = await openSheet({ localStorage: storage });
  const options = await openOptionsAdvanced(h);
  const custom = await openGlobalLists(h);
  h.userClick(customRows(h)[6]);
  await flushAsyncTurns(2);
  await confirmNestedList(h, custom, "바\n사");
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [["가", "나"]]);

  h.userClick(options.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(6);
  assert.equal(options.open, false);
  assert.deepEqual(
    h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(),
    [["가", "나"]],
    "parent cancel rolls back the staged global list draft"
  );
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.sheet-options")).customLists, [["가", "나"]]);

  // Reopening the options screen starts from the saved global list, not the discarded draft.
  const reopened = await openOptionsAdvanced(h);
  const reopenedCustom = await openGlobalLists(h);
  assert.equal(customRows(h).length, 7);
  assert.equal(customRows(h)[6].textContent, "가, 나");
  h.userClick(byId(h, "btn-sheet-custom-lists-add"));
  await flushAsyncTurns(2);
  await confirmNestedList(h, reopenedCustom, "제주\n강원");
  h.userClick(reopened.querySelector(".dialog-close"));
  await flushAsyncTurns(6);
  assert.equal(reopened.open, false);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [["가", "나"]]);
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.sheet-options")).customLists, [["가", "나"]]);

  // Parent confirm without touching the list dialog keeps the saved global list as-is.
  await openOptionsAdvanced(h);
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(10);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [["가", "나"]]);
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.sheet-options")).customLists, [["가", "나"]]);
});

test("PD-1183 options source keeps the global list save behind the parent confirm", () => {
  const optionsUi = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js"), "utf8");
  assert.match(optionsUi, /pendingGlobalLists = lists\.map/);
  assert.match(optionsUi, /getPendingGlobalLists/);
  assert.match(optionsUi, /resetGlobalPending/);
  assert.match(optionsUi, /customLists: sheetCustomListsController\?\.getPendingGlobalLists\?\.\(\) \?\? prev\.customLists/);
  assert.doesNotMatch(optionsUi, /scope === "global" \? saveGlobalCustomLists/);
});
