import assert from "node:assert/strict";
import test from "node:test";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// PD-1184: the global custom list draft is transactional for one open SHEET options dialog session.
// It stages in memory, persists once on parent confirm, is discarded on parent cancel/title
// close/programmatic close and on app restart, while a confirmed list reloads after restart.

const byId = (h, id) => h.document.getElementById(id);
const customRows = (h) => [...h.document.querySelectorAll("#sheet-custom-lists-list .sheet-custom-row")];
const SHEET_OPTIONS_KEY = "consorsoffice.sheet-options";

const globalOptions = (lists) =>
  createMemoryStorage({ [SHEET_OPTIONS_KEY]: JSON.stringify({ customLists: lists }) });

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

async function stageList(h, dlg, editorText) {
  h.userClick(byId(h, "btn-sheet-custom-lists-add"));
  await flushAsyncTurns(2);
  const editor = byId(h, "sheet-custom-lists-items");
  editor.value = editorText;
  editor.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-ok"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);
}

function storedLists(storage) {
  return JSON.parse(storage.getItem(SHEET_OPTIONS_KEY)).customLists;
}

function spySheetOptionWrites(storage) {
  let writes = 0;
  const original = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === SHEET_OPTIONS_KEY) writes += 1;
    original(key, value);
  };
  return () => writes;
}

test("PD-1184 nested confirm stages only, parent confirm persists once and emits one change", async () => {
  const storage = globalOptions([["가", "나"]]);
  const h = await openSheet({ localStorage: storage });
  let changes = 0;
  h.document.addEventListener("eo-doc-options-change", () => {
    changes += 1;
  });
  const writes = spySheetOptionWrites(storage);
  const options = await openOptionsAdvanced(h);
  const nested = await openGlobalLists(h);
  h.userClick(customRows(h)[6]);
  await flushAsyncTurns(2);
  await stageList(h, nested, "다\n라");

  assert.equal(options.open, true);
  assert.equal(writes(), 0, "nested confirm must not write consorsoffice.sheet-options");
  assert.equal(changes, 0, "nested confirm must not emit eo-doc-options-change");
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [["가", "나"]]);
  assert.deepEqual(storedLists(storage), [["가", "나"]]);

  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(10);
  assert.equal(options.open, false);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [
    ["가", "나"],
    ["다", "라"],
  ]);
  assert.deepEqual(storedLists(storage), [["가", "나"], ["다", "라"]]);
  assert.equal(writes(), 1, "parent confirm persists the staged list once");
  assert.equal(changes, 1, "parent confirm emits one options change");
  assert.deepEqual(
    h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(),
    [],
    "options-screen global save must not touch the workbook list"
  );
});

test("PD-1184 parent cancel, title close, and programmatic close discard the staged draft", async () => {
  const storage = globalOptions([["가", "나"]]);
  const h = await openSheet({ localStorage: storage });
  let changes = 0;
  h.document.addEventListener("eo-doc-options-change", () => {
    changes += 1;
  });
  const countWrites = spySheetOptionWrites(storage);
  const options = await openOptionsAdvanced(h);
  const nested = await openGlobalLists(h);
  h.userClick(customRows(h)[6]);
  await flushAsyncTurns(2);
  await stageList(h, nested, "바\n사");

  // Cancelling the nested dialog keeps the staged draft while the parent stays open.
  const again = await openGlobalLists(h);
  assert.equal(customRows(h)[7].textContent, "바, 사");
  h.userClick(again.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.equal(again.open, false);
  const reopened = await openGlobalLists(h);
  assert.equal(customRows(h)[7].textContent, "바, 사");
  h.userClick(reopened.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  // Title close discards the draft.
  h.userClick(options.querySelector(".dialog-close"));
  await flushAsyncTurns(6);
  assert.equal(options.open, false);
  await openOptionsAdvanced(h);
  await openGlobalLists(h);
  assert.equal(customRows(h).length, 7);
  assert.equal(customRows(h)[6].textContent, "가, 나");

  // Stage again, then close the options dialog programmatically (close event path).
  const nested2 = byId(h, "sheet-custom-lists-dialog");
  h.userClick(customRows(h)[6]);
  await flushAsyncTurns(2);
  await stageList(h, nested2, "제주\n강원");
  byId(h, "sheet-options-dialog").close();
  await flushAsyncTurns(6);
  await openOptionsAdvanced(h);
  await openGlobalLists(h);
  assert.equal(customRows(h).length, 7);
  assert.equal(customRows(h)[6].textContent, "가, 나");

  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [["가", "나"]]);
  assert.deepEqual(storedLists(storage), [["가", "나"]]);
  assert.equal(countWrites(), 0);
  assert.equal(changes, 0);
});

test("PD-1184 app restart discards an unconfirmed draft and reloads a confirmed one", async () => {
  const storage = globalOptions([["가", "나"]]);

  // First session stages a draft without confirming the parent options dialog.
  const first = await openSheet({ localStorage: storage });
  await openOptionsAdvanced(first);
  const nested = await openGlobalLists(first);
  first.userClick(customRows(first)[6]);
  await flushAsyncTurns(2);
  await stageList(first, nested, "다\n라");
  assert.deepEqual(storedLists(storage), [["가", "나"]]);

  // Restart: a fresh page/WebUI sandbox with the same persisted storage discards the draft.
  const second = await openSheet({ localStorage: storage });
  assert.deepEqual(second.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [["가", "나"]]);
  await openOptionsAdvanced(second);
  await openGlobalLists(second);
  assert.equal(customRows(second).length, 7);
  assert.equal(customRows(second)[6].textContent, "가, 나");

  // Confirm a new draft in the second session, then restart again.
  const secondNested = byId(second, "sheet-custom-lists-dialog");
  second.userClick(customRows(second)[6]);
  await flushAsyncTurns(2);
  await stageList(second, secondNested, "마\n바");
  second.userClick(byId(second, "btn-sheet-opt-ok"));
  await flushAsyncTurns(10);
  assert.deepEqual(storedLists(storage), [["가", "나"], ["마", "바"]]);

  const third = await openSheet({ localStorage: storage });
  assert.deepEqual(third.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [
    ["가", "나"],
    ["마", "바"],
  ]);
  await openOptionsAdvanced(third);
  await openGlobalLists(third);
  assert.equal(customRows(third).length, 8);
  assert.equal(customRows(third)[7].textContent, "마, 바");
  third.userClick(customRows(third)[7]);
  await flushAsyncTurns(2);
  assert.equal(byId(third, "sheet-custom-lists-items").value, "마\n바");
});
