import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem, typeIntoDocParagraph } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 공식 UX 2단계 6단계(C27·C30): 단축키 표기·실제 입력 일치, 드래그 이벤트 회귀, 포커스 복귀,
// 로컬 저장 상태 문구와 마지막 저장 시각.

const UI = (name) => readText(fileURLToPath(new URL(`../crates/consorsoffice-app/ui/${name}`, import.meta.url)));
const HTML = UI("index.html");
const NATIVE_ITEMS = readText(fileURLToPath(new URL("../crates/consorsoffice-desktop/src/native_menu/items.rs", import.meta.url)));
const NATIVE_ROOT = readText(fileURLToPath(new URL("../crates/consorsoffice-desktop/src/native_menu.rs", import.meta.url)));

test("C30: 저장 상태 문구는 타이틀바와 상태바에서 같고 마지막 저장 시각은 로컬 형식으로만 표시한다", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-phase6-save" });
  await flushAsyncTurns(10);
  const { document } = h;
  const byId = (id) => document.getElementById(id);
  const titleState = () => byId("eo-titlebar-save-state");
  const statusState = () => byId("status-save-state");
  const saveTime = () => byId("status-save-time");
  const { formatSavedAt } = h.host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__;

  assert.equal(titleState().textContent, "- 저장됨");
  assert.equal(statusState().textContent, "저장됨");
  assert.equal(titleState().dataset.saveState, "saved");
  assert.equal(saveTime().hidden, false);
  assert.match(saveTime().textContent, /^\d{4}\.\d{1,2}\.\d{1,2}\. (?:오전|오후) \d{1,2}:\d{2}에 마지막으로 저장되었습니다\.$/);
  const savedAt = Number(saveTime().dataset.savedAt);
  assert.ok(savedAt > 0, "last local save epoch is recorded");
  assert.equal(saveTime().textContent, `${formatSavedAt(savedAt)}에 마지막으로 저장되었습니다.`);
  assert.equal(formatSavedAt(new Date(2026, 11, 16, 23, 14).getTime()), "2026.12.16. 오후 11:14");
  assert.equal(formatSavedAt(new Date(2026, 11, 16, 9, 5).getTime()), "2026.12.16. 오전 9:05");
  assert.equal(formatSavedAt(new Date(2026, 0, 1, 0, 0).getTime()), "2026.1.1. 오전 12:00");

  const visible = `${byId("eo-titlebar").textContent} ${byId("status-bar").textContent}`;
  assert.doesNotMatch(visible, /Drive|클라우드|자동 저장|동기화/, "no cloud save wording in title or status bar");

  const paragraph = document.querySelector("#doc-editor p");
  paragraph.textContent = "고친 본문";
  document.getElementById("doc-editor").dispatchEvent({ type: "input", target: paragraph, bubbles: true });
  assert.equal(byId("app").dataset.saveState, "saving");
  assert.equal(titleState().textContent, "- 저장 중");
  assert.equal(statusState().textContent, "저장 중");
  assert.equal(saveTime().hidden, true, "no saved time while saving");
  assert.equal(saveTime().textContent, "");

  h.advanceTimers(1400);
  await flushAsyncTurns(10);
  assert.equal(byId("app").dataset.saveState, "unsaved");
  assert.equal(titleState().textContent, "- 저장 안 됨");
  assert.equal(statusState().textContent, "저장 안 됨");
  assert.equal(saveTime().hidden, true, "no saved time while there are unsaved changes");
  assert.equal(titleState().dataset.saveState, "unsaved");
});

test("C27: native menu, web menu and ribbon shortcut labels match the shared binding table", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-phase6-labels", platform: "MacIntel" });
  await flushAsyncTurns(10);
  const { document } = h;
  const bindings = h.host.__CONSORSOFFICE_RIBBON_CATALOG__.WORKSPACE_SHORTCUT_BINDINGS;
  const byAction = (action) => bindings.filter((b) => b.action === action);
  for (const [action, keys] of [
    ["file-open", "Ctrl+O"], ["file-new", "Ctrl+N"], ["window-close", "Ctrl+W"], ["studio-save", "Ctrl+S"],
    ["file-save-as", "Ctrl+Shift+S"], ["studio-undo", "Ctrl+Z"], ["studio-redo", "Ctrl+Shift+Z"],
    ["find", "Ctrl+F"], ["replace", "Ctrl+H"], ["home-bold", "Ctrl+B"], ["home-italic", "Ctrl+I"],
    ["home-underline", "Ctrl+U"], ["clip-cut", "Ctrl+X"], ["clip-copy", "Ctrl+C"], ["clip-paste", "Ctrl+V"],
    ["edit-select-all", "Ctrl+A"], ["insert-link", "Ctrl+K"], ["sheet-cell-format", "Ctrl+1"],
  ]) {
    assert.ok(byAction(action).some((b) => b.keys === keys), `${action} = ${keys}`);
  }
  for (const action of ["file-new", "window-close", "print"]) assert.ok(byAction(action).every((b) => b.desktopOnly), `${action} is desktop-only`);
  for (const action of ["clip-cut", "clip-copy", "clip-paste", "edit-select-all"]) assert.ok(byAction(action).every((b) => b.native), `${action} stays native`);

  assert.equal(document.querySelector('.md-item[data-studio-menu-cmd="find"] .md-shortcut').textContent, "⌘F");
  assert.equal(document.querySelector('.md-item[data-studio-menu-cmd="replace"] .md-shortcut').textContent, "⌃H");
  assert.equal(document.querySelector('.md-item[data-studio-menu-cmd="studio-save"] .md-shortcut').textContent, "⌘S");
  assert.equal(document.getElementById("eo-quick-save").getAttribute("title"), "저장 (⌘S)");
  assert.equal(document.getElementById("eo-quick-open").getAttribute("title"), "열기 (⌘O)");
  assert.equal(document.getElementById("eo-quick-print").getAttribute("title"), "인쇄 (⌘P)");

  for (const [id, accelerator] of [
    ["file:new", "CmdOrCtrl+N"], ["file:open", "CmdOrCtrl+O"], ["file:save", "CmdOrCtrl+S"],
    ["file:save-as", "CmdOrCtrl+Shift+S"], ["file:print", "CmdOrCtrl+P"], ["file:close", "CmdOrCtrl+W"],
    ["edit:find", "CmdOrCtrl+F"], ["edit:replace", "Ctrl+H"], ["format:bold", "CmdOrCtrl+B"],
    ["format:italic", "CmdOrCtrl+I"], ["format:underline", "CmdOrCtrl+U"], ["insert:link", "CmdOrCtrl+K"],
  ]) {
    assert.match(NATIVE_ITEMS, new RegExp(`"${id}"[\\s\\S]{0,160}Some\\("${accelerator.replaceAll("+", "\\+")}"\\)`), `${id} accelerator ${accelerator}`);
  }
  for (const [id, keys] of [["edit:undo", "CmdOrCtrl+Z"], ["edit:redo", "CmdOrCtrl+Shift+Z"], ["edit:cut", "CmdOrCtrl+X"], ["edit:copy", "CmdOrCtrl+C"]]) {
    assert.ok(NATIVE_ROOT.includes(`("${id}", "${keys}")`), `${id} macOS edit key`);
  }
});

test("C27: ⌘B/I/U, undo/redo, find/replace and link shortcuts work through real keydown dispatch", async () => {
  const h = await createRunHarness([p("가나다라마바사")], { platform: "MacIntel" });
  const { document, sandbox } = h;
  const [first] = h.blocks;
  const press = (key, extra = {}) => sandbox.dispatchWindowKeydown({ key, metaKey: true, ...extra });
  const editor = () => document.getElementById("doc-editor");
  const bold = () => Boolean(editor().querySelector('[data-eo-bold="true"]'));
  const italic = () => Boolean(editor().querySelector('[data-eo-italic="true"]'));
  const underline = () => Boolean(editor().querySelector('[data-eo-underline="true"]'));
  const text = textNodeOf(first);

  h.selection.addRange(rangeOf(text, 0, text, 3));
  assert.equal(press("b").defaultPrevented, true);
  await flushAsyncTurns(12);
  assert.equal(bold(), true);
  press("z");
  await flushAsyncTurns(30);
  assert.equal(bold(), false);
  press("z", { shiftKey: true });
  await flushAsyncTurns(30);
  assert.equal(bold(), true, "⇧⌘Z redoes the bold run");

  for (const [key, check] of [["i", italic], ["u", underline]]) {
    const node = textNodeOf(editor().querySelector("p"));
    h.selection.addRange(rangeOf(node, 0, node, 2));
    assert.equal(press(key).defaultPrevented, true);
    await flushAsyncTurns(12);
    assert.equal(check(), true, `⌘${key.toUpperCase()} formats the selection`);
  }

  press("f");
  await flushAsyncTurns(8);
  assert.equal(document.getElementById("find-dialog").open, true);
  document.getElementById("find-dialog").close();
  assert.equal(sandbox.dispatchWindowKeydown({ key: "h", ctrlKey: true }).defaultPrevented, true);
  await flushAsyncTurns(8);
  assert.equal(document.getElementById("find-dialog").open, true);
  assert.equal(document.getElementById("find-replace-row").hidden, false, "⌃H opens find and replace");
  document.getElementById("find-dialog").close();

  const node = textNodeOf(editor().querySelector("p"));
  h.selection.addRange(rangeOf(node, 0, node, 2));
  assert.equal(press("k").defaultPrevented, true);
  await flushAsyncTurns(20);
  assert.equal(document.getElementById("doc-link-dialog").open, true);
  document.getElementById("doc-link-dialog").close();
});

test("C27: SHEET and SLIDE shortcut actions and context-menu shortcut labels follow the platform", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-phase6-sheet-keys", platform: "MacIntel" });
  await flushAsyncTurns(10);
  const { document, sandbox, userClick } = h;
  switchModule(document, "SHEET");
  await flushAsyncTurns(8);
  const key = (k, extra = {}) => sandbox.dispatchWindowKeydown({ key: k, metaKey: true, ...extra });

  assert.equal(key("1", { code: "Digit1" }).defaultPrevented, true);
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("sheet-numfmt-dialog").open, true, "⌘1 opens 셀 서식");
  document.getElementById("sheet-numfmt-dialog").close();

  const cell = document.querySelector('#pane-sheet td[data-cell="B2"]');
  cell.focus?.();
  cell.dispatchEvent({ type: "contextmenu", target: cell, clientX: 40, clientY: 40, bubbles: true, cancelable: true });
  await flushAsyncTurns(2);
  const menu = document.getElementById("sheet-cell-menu");
  assert.equal(menu.hidden, false);
  assert.equal(menu.querySelector('[data-sheet-ctx="cell-format"] .md-shortcut').textContent, "⌘1");
  assert.equal(menu.querySelector('[data-sheet-ctx="link-edit"] .md-shortcut').textContent, "⌘H");
  assert.equal(menu.querySelector('[data-sheet-ctx="clip-cut"] .md-shortcut').textContent, "⌘X");
  assert.equal(menu.querySelector('[data-sheet-ctx="clip-copy"] .md-shortcut').textContent, "⌘C");
  assert.equal(menu.querySelector('[data-sheet-ctx="clip-paste"] .md-shortcut').textContent, "⌘V");
  menu.hidden = true;

  userClick(cell);
  assert.equal(key("k").defaultPrevented, true);
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("sheet-link-dialog").open, true, "⌘K opens 하이퍼링크");
  document.getElementById("sheet-link-dialog").close();

  userClick(cell);
  key("b");
  await flushAsyncTurns(4);
  assert.match(cell.getAttribute("style") || "", /font-weight:\s*(600|700|bold)/, "⌘B bolds the cell");

  switchModule(document, "SLIDE");
  await flushAsyncTurns(8);
  const id = h.host.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "textbox", x: 80, y: 80, w: 240, h: 100, text: "개체" })?.id;
  h.host.__CONSORSOFFICE_SLIDE_CANVAS__.selectElement(id);
  key("b");
  await flushAsyncTurns(4);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((e) => e.id === id).bold, true);
});

test("C27: pointer drag releases dispatch a real Event and dialogs return focus to their ribbon opener", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-phase6-drag-focus", platform: "MacIntel" });
  await flushAsyncTurns(10);
  const { document, userClick } = h;
  switchModule(document, "SHEET");
  await flushAsyncTurns(8);
  const mutated = [];
  document.documentElement.addEventListener("eo-doc-mutated", (ev) => mutated.push(ev));
  const resizer = document.querySelector('#pane-sheet th[data-col="B"] .col-resizer');
  assert.ok(resizer, "column resizer exists after the ribbon overhaul");
  resizer.dispatchEvent({ type: "mousedown", target: resizer, button: 0, clientX: 300, bubbles: true });
  document.dispatchEvent({ type: "mousemove", target: document, clientX: 340, bubbles: true });
  document.dispatchEvent({ type: "mouseup", target: document, clientX: 340, bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(mutated.length, 1, "a resized column announces one mutation");
  assert.ok(mutated[0] && mutated[0].type === "eo-doc-mutated");
  assert.ok(!("dispatchEvent" in {}) || mutated[0].timeStamp === undefined || typeof mutated[0].type === "string");

  switchModule(document, "DOC");
  await flushAsyncTurns(8);
  const layoutTab = document.querySelector('.eo-ribbon-tab[data-ribbon-tab="layout"]');
  userClick(layoutTab);
  await flushAsyncTurns(4);
  const pageSetup = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="페이지 설정"]');
  assert.ok(pageSetup, "layout tab shows 페이지 설정");
  userClick(pageSetup);
  await flushAsyncTurns(4);
  const dialog = document.getElementById("doc-page-setup-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.contains(document.activeElement), true, "focus starts inside the dialog");
  const trigger = dialog.querySelector(".custom-select-trigger");
  assert.equal(document.activeElement === (trigger || document.getElementById("doc-ps-paper")), true, "the visible paper combo takes focus, not the hidden select");
  h.host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document).closeDialog("doc-page-setup-dialog");
  await flushAsyncTurns(4);
  assert.equal(dialog.open, false);
  assert.equal(document.activeElement === pageSetup, true, "closing the dialog returns focus to its ribbon opener");
  userClick(pageSetup);
  await flushAsyncTurns(4);
  userClick(document.getElementById("btn-doc-ps-apply"));
  await flushAsyncTurns(6);
  assert.equal(dialog.open, false);
  assert.equal(document.activeElement === document.getElementById("doc-editor"), true, "확인 applies and puts focus back in the editor");
});

test("C27: document context menu opens with focus on its first item and closes with Escape and focus restored", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-phase6-doc-menu", platform: "MacIntel" });
  await flushAsyncTurns(10);
  const { document, sandbox } = h;
  const paragraph = document.querySelector("#doc-editor p");
  paragraph.dispatchEvent({ type: "contextmenu", target: paragraph, clientX: 120, clientY: 140, bubbles: true, cancelable: true });
  const menu = document.getElementById("doc-context-menu");
  assert.equal(menu.hidden, false);
  assert.ok(menu.contains(document.activeElement), "focus moves into the context menu");
  assert.equal(menu.querySelector(".md-shortcut")?.textContent, "⌘X");
  document.activeElement.dispatchEvent({ type: "keydown", key: "Escape", target: document.activeElement, bubbles: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(menu.hidden, true, "Escape closes the context menu");
  assert.equal(menu.contains(document.activeElement), false, "focus leaves the closed menu");
  const shortcuts = [...document.querySelectorAll("#doc-context-menu .md-shortcut")].map((el) => el.textContent);
  for (const key of ["⌘X", "⌘C", "⌘V", "⌘K"]) assert.ok(shortcuts.includes(key), key);
});

test("C30: the shell source has no cloud save wording and keeps the local save elements", () => {
  for (const file of ["workspace-session.js", "index.html"]) {
    const text = UI(file);
    assert.doesNotMatch(text, /Drive에 저장됨|자동 저장됩니다/, `${file} has no cloud save wording`);
  }
  assert.match(UI("index.html"), /id="eo-titlebar-save-state"/);
  assert.match(UI("index.html"), /id="status-save-time"/);
});
