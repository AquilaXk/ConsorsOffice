import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";

// PD-1101: DOC 읽기 모드 탐색 창(#outline-dialog), 메모 표시(#doc-review-pane), 도구 ▸ 찾기(#find-dialog)
// reuse the existing panes/dialogs with strict read-only guards and localStorage persistence.

const STORAGE_KEY = "consorsoffice.doc.readingMode";
const $ = (document, id) => document.getElementById(id);
const app = (h) => $(h.document, "app");
const editor = (h) => $(h.document, "doc-editor");
const open = (h) => h.userClick(studioItem(h.document, "view-reading"));
const act = (h, name) => h.userClick(h.document.querySelector(`[data-doc-reading-act="${name}"]`));
const key = (h, k, over = {}) => h.sandbox.dispatchWindowKeydown({ key: k, target: h.document.body, ...over });

async function openDoc(opts = {}) {
  const storage = opts.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-doc-read-mode-pd1101", ...opts, localStorage: storage });
  await flushAsyncTurns(10);
  return { h, storage };
}

function seedDocWithHeadingAndComment(h) {
  const ed = editor(h);
  ed.innerHTML = "<h1>첫 제목</h1><p>읽기 모드 탐색 검색 표본 문장입니다.</p><h2>둘째 제목</h2><p>다른 문단 내용입니다.</p>";
  const notes = h.host.__CONSORSOFFICE_DOC_NOTES_API__;
  const p = ed.querySelector("p");
  const r = h.document.createRange();
  r.setStart(p.firstChild, 0);
  r.setEnd(p.firstChild, 5);
  notes.addComment("검토 메모 테스트", "김검토", "2026-12-28T10:00:00Z", { range: r, undo: false, feedback: false });
}

test("도구 ▸ 찾기 opens #find-dialog in read-only find mode and blocks replace", async () => {
  const { h } = await openDoc();
  seedDocWithHeadingAndComment(h);
  open(h);
  await flushAsyncTurns(4);

  // Opening 도구 menu keeps it open (menu-keyboard click-outside guard exempts .doc-reading-bar)
  h.userClick($(h.document, "btn-doc-reading-tools"));
  assert.equal($(h.document, "doc-reading-tools-menu").classList.contains("open"), true);
  assert.equal($(h.document, "btn-doc-reading-tools").getAttribute("aria-expanded"), "true");

  act(h, "find");
  await flushAsyncTurns(4);
  const dlg = $(h.document, "find-dialog");
  assert.equal(dlg.open, true);
  assert.equal(dlg.dataset.findReplacing, "false");
  const replaceTab = $(h.document, "find-tab-replace");
  assert.equal(replaceTab.disabled, true);
  assert.equal(replaceTab.getAttribute("aria-disabled"), "true");

  // Attempting to switch to replace tab or trigger native edit:replace stays blocked
  h.userClick(replaceTab);
  assert.equal(dlg.dataset.findReplacing, "false");
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("edit:replace"), false);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("edit:find"), true);

  // Querying inside #find-dialog finds text in the read-only document
  const query = $(h.document, "find-query");
  query.value = "표본";
  query.dispatchEvent({ type: "input", target: query, bubbles: true });
  await flushAsyncTurns(4);
  assert.match($(h.document, "find-count").textContent, /1 \/ 1/);

  // Esc does not exit reading mode while #find-dialog is open, and document-capture Esc closes #find-dialog
  assert.equal(key(h, "Escape").defaultPrevented, false);
  assert.equal(app(h).dataset.docReading, "columns");
  h.document.dispatchEvent({ type: "keydown", key: "Escape", target: h.document.body, preventDefault() {}, stopPropagation() {} });
  assert.equal(dlg.open, false);
  assert.equal(app(h).dataset.docReading, "columns");

  // Ctrl+F re-opens #find-dialog in reading mode
  assert.equal(key(h, "f", { ctrlKey: true }).defaultPrevented, true);
  await flushAsyncTurns(4);
  assert.equal(dlg.open, true);
  assert.equal(dlg.dataset.findReplacing, "false");

  // Leaving reading mode closes #find-dialog and allows replace again
  act(h, "edit");
  await flushAsyncTurns(4);
  assert.equal(app(h).dataset.docReading, undefined);
  assert.equal(dlg.open, false);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("edit:replace"), true);
});

test("보기 ▸ 탐색 창 reuses #outline-dialog, docks on left marker, and blocks mutating actions in reading mode", async () => {
  const { h, storage } = await openDoc();
  seedDocWithHeadingAndComment(h);
  open(h);
  await flushAsyncTurns(4);

  // Switching between 도구 and 보기 menus is mutually exclusive
  h.userClick($(h.document, "btn-doc-reading-tools"));
  assert.equal($(h.document, "doc-reading-tools-menu").classList.contains("open"), true);
  h.userClick($(h.document, "btn-doc-reading-menu"));
  assert.equal($(h.document, "doc-reading-tools-menu").classList.contains("open"), false);
  assert.equal($(h.document, "doc-reading-view-menu").classList.contains("open"), true);

  act(h, "nav-pane");
  await flushAsyncTurns(4);
  const outline = $(h.document, "outline-dialog");
  assert.equal(outline.open, true);
  assert.equal(app(h).dataset.docReadingNav, "open");
  assert.equal(h.document.querySelector('[data-doc-reading-act="nav-pane"]').getAttribute("aria-checked"), "true");
  assert.equal(h.host.__CONSORSOFFICE_DOC_READING_MODE__.getPrefs().navPaneOpen, true);

  // Heading rows render from the existing doc-nav-pane controller
  const rows = [...outline.querySelectorAll("#outline-list .outline-item")];
  assert.equal(rows.length, 2);

  // Right-click heading context menu disables mutating items in reading mode
  const htmlBefore = editor(h).innerHTML;
  rows[0].dispatchEvent({ type: "contextmenu", target: rows[0], bubbles: true, cancelable: true, clientX: 40, clientY: 120 });
  await flushAsyncTurns(2);
  const ctxMenu = $(h.document, "doc-nav-menu");
  const disabledLabels = [...ctxMenu.querySelectorAll('.md-item[aria-disabled="true"] .md-label')].map((el) => el.textContent);
  for (const label of ["수준 올리기(M)", "수준 내리기(T)", "앞에 새 제목 삽입(B)", "뒤에 새 제목 삽입(A)", "새 부제(U)", "삭제(D)"]) {
    assert.equal(disabledLabels.includes(label), true, `${label} must be disabled in reading mode`);
  }
  assert.equal(editor(h).innerHTML, htmlBefore);

  // Alt+Shift+ArrowDown keyboard reorder is blocked in reading mode
  rows[0].dispatchEvent({ type: "keydown", target: rows[0], key: "ArrowDown", altKey: true, shiftKey: true, bubbles: true, cancelable: true });
  await flushAsyncTurns(2);
  assert.equal(editor(h).querySelector("h1").textContent, "첫 제목");

  // Search options menu disables 바꾸기(R)… in reading mode
  h.userClick($(h.document, "doc-nav-search-btn"));
  await flushAsyncTurns(2);
  const optDisabled = [...$(h.document, "doc-nav-search-options-menu").querySelectorAll('.md-item[aria-disabled="true"] .md-label')].map((el) => el.textContent);
  assert.equal(optDisabled.includes("바꾸기(R)…"), true);

  // Closing #outline-dialog manually updates navPaneOpen to false and persists (harness close() omits the native close event)
  outline.close();
  outline.dispatchEvent({ type: "close", target: outline });
  await flushAsyncTurns(2);
  assert.equal(app(h).dataset.docReadingNav, undefined);
  assert.equal(h.document.querySelector('[data-doc-reading-act="nav-pane"]').getAttribute("aria-checked"), "false");
  assert.equal(h.host.__CONSORSOFFICE_DOC_READING_MODE__.getPrefs().navPaneOpen, false);
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)).navPaneOpen, false);
});

test("보기 ▸ 메모 표시 defaults hidden in reading mode, toggles #doc-review-pane, and blocks delete/accept/reject", async () => {
  const { h, storage } = await openDoc();
  seedDocWithHeadingAndComment(h);
  const pane = $(h.document, "doc-review-pane");
  assert.equal(pane.hidden, false, "editing mode auto-shows comment pane");

  open(h);
  await flushAsyncTurns(4);
  assert.equal(pane.hidden, true, "reading mode hides comment pane by default until 메모 표시 is enabled");
  assert.equal(h.document.querySelector('[data-doc-reading-act="show-comments"]').getAttribute("aria-checked"), "false");

  act(h, "show-comments");
  await flushAsyncTurns(4);
  assert.equal(pane.hidden, false);
  assert.equal(h.document.querySelector('[data-doc-reading-act="show-comments"]').getAttribute("aria-checked"), "true");
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)).showComments, true);

  // Attempting to delete comment from review pane in reading mode is blocked
  const delBtn = pane.querySelector('button[data-comment-act="delete"]');
  assert.ok(delBtn);
  h.userClick(delBtn);
  await flushAsyncTurns(2);
  assert.equal(editor(h).querySelectorAll("article[data-eo-comment-id]").length, 1, "comment survives delete click in reading mode");

  // Closing reading mode preserves showComments pref AND restores editing mode review pane
  act(h, "edit");
  await flushAsyncTurns(4);
  assert.equal(app(h).dataset.docReading, undefined);
  assert.equal(pane.hidden, false, "editing mode review pane returns");
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)).showComments, true);

  // Re-entering reading mode restores 메모 표시 automatically, then manual close persists false
  open(h);
  await flushAsyncTurns(4);
  assert.equal(pane.hidden, false);
  h.userClick($(h.document, "btn-doc-review-close"));
  await flushAsyncTurns(2);
  assert.equal(pane.hidden, true);
  assert.equal(h.document.querySelector('[data-doc-reading-act="show-comments"]').getAttribute("aria-checked"), "false");
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)).showComments, false);
});

test("reading mode preferences persist across reload and fail closed on corrupted storage", async () => {
  const { h: h1, storage } = await openDoc();
  seedDocWithHeadingAndComment(h1);
  open(h1);
  await flushAsyncTurns(4);
  act(h1, "width:narrow");
  act(h1, "color:sepia");
  act(h1, "nav-pane");
  act(h1, "show-comments");
  await flushAsyncTurns(4);
  const saved = storage.getItem(STORAGE_KEY);
  assert.deepEqual(JSON.parse(saved), {
    layout: "columns",
    width: "narrow",
    color: "sepia",
    navPaneOpen: true,
    showComments: true,
  });

  // Closing reading mode does NOT wipe navPaneOpen/showComments from persisted prefs
  act(h1, "edit");
  await flushAsyncTurns(4);
  assert.equal($(h1.document, "outline-dialog").open, false);
  assert.deepEqual(JSON.parse(storage.getItem(STORAGE_KEY)), {
    layout: "columns",
    width: "narrow",
    color: "sepia",
    navPaneOpen: true,
    showComments: true,
  });

  // Re-open in a fresh harness seeded with the saved storage
  const reloadStorage = createMemoryStorage();
  reloadStorage.setItem(STORAGE_KEY, saved);
  const h2 = await createWorkspaceHarness({
    search: "?module=DOC&win=w-doc-read-mode-pd1101-reload",
    localStorage: reloadStorage,
  });
  await flushAsyncTurns(10);
  seedDocWithHeadingAndComment(h2);
  open(h2);
  await flushAsyncTurns(4);
  assert.equal(app(h2).dataset.docReading, "columns");
  assert.equal(app(h2).dataset.docReadingWidth, "narrow");
  assert.equal(app(h2).dataset.docReadingColor, "sepia");
  assert.equal($(h2.document, "outline-dialog").open, true);
  assert.equal($(h2.document, "doc-review-pane").hidden, false);
  act(h2, "edit");

  // Malicious/corrupted storage values fail closed to defaults
  for (const bad of ["{bad json", "[]", "null", JSON.stringify({ layout: "evil", width: 99, color: "__proto__", navPaneOpen: "yes", showComments: 1 })]) {
    const badStorage = createMemoryStorage();
    badStorage.setItem(STORAGE_KEY, bad);
    const hBad = await createWorkspaceHarness({
      search: "?module=DOC&win=w-doc-read-mode-bad",
      localStorage: badStorage,
    });
    await flushAsyncTurns(8);
    assert.deepEqual(hBad.host.__CONSORSOFFICE_DOC_READING_MODE__.getPrefs(), {
      layout: "columns",
      width: "wide",
      color: "none",
      navPaneOpen: false,
      showComments: false,
    });
  }
});

test("native view:outline is allowed in reading mode and syncs the nav-pane check state", async () => {
  const { h } = await openDoc();
  seedDocWithHeadingAndComment(h);
  open(h);
  await flushAsyncTurns(4);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("view:outline"), true);
  await flushAsyncTurns(4);
  assert.equal($(h.document, "outline-dialog").open, true);
  assert.equal(app(h).dataset.docReadingNav, "open");
  assert.equal(h.document.querySelector('[data-doc-reading-act="nav-pane"]').getAttribute("aria-checked"), "true");
  act(h, "edit");
});
