// 모달 전수 매칭 배치 21 완전 번들 PD-1071:
// 하이퍼링크 삽입 대화상자의 `화면 설명(P)…` 편집, 최근 주소 목록(전자 메일·열어 본 페이지·최근에 사용한 파일)의
// 영속화·상한·삭제·키보드 동작, 접근키 밑줄·명시적 바인딩, `새 문서 만들기(N)` 탭을 실제 동작까지 고정한다.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");
const DESIGN = readText(path.join(REPO, "docs/design-system.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const RECENT_EMAILS = "consorsoffice.sheet.recentLinkEmails";
const RECENT_PAGES = "consorsoffice.sheet.recentLinkPages";
const RECENT_FILES = "consorsoffice.sheet.recentLinkFiles";
const URL_A = "https://example.com/a?b=1";
const FILE_A = "file:///Users/me/Report.xlsx";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

const byId = (h, id) => h.document.getElementById(id);
const key = (h, el, name) => el.dispatchEvent({ type: "keydown", key: name, target: el });
async function openSheet(localStorage) {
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
  const converts = [];
  const h = await createWebUiDom({
    localStorage,
    testIpc: async (command, payload) => {
      if (command === "convert_document_format") converts.push(JSON.parse(String(payload)));
      return offline[command](payload);
    },
  });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  return { ...h, converts };
}
const clickMenu = async (h, selector) => {
  h.userClick(h.document.querySelector(selector));
  await flushAsyncTurns(8);
};
const selectCell = async (h, ref) => {
  const cell = h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
  cell.focus();
  cell.dispatchEvent({ type: "mousedown", target: cell, button: 0, bubbles: true });
  cell.dispatchEvent({ type: "mouseup", target: cell, button: 0, bubbles: true });
  await flushAsyncTurns(4);
  return cell;
};
const openDialog = (h) => clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
const apply = async (h) => {
  h.userClick(byId(h, "btn-sheet-link-apply"));
  await flushAsyncTurns(20);
};
const save = async (h) => {
  h.userClick(studioItem(h.document, "studio-save"));
  await flushAsyncTurns(12);
  return h.converts.at(-1);
};
const valuesOf = (list) => [...list.children].map((li) => li.dataset.value);

test("PD-1071 adds 화면 설명(P)… buttons, the recent lists, access key underlines and explicit bindings", async () => {
  const h = await openSheet(memoryStorage());
  await openDialog(h);
  const dlg = byId(h, "sheet-link-dialog");
  assert.deepEqual([...dlg.querySelectorAll('[id^="btn-sheet-link-tip-"]')].map((el) => el.textContent), [
    "화면 설명(P)…", "화면 설명(P)…", "화면 설명(P)…", "화면 설명(P)…",
  ]);
  const lazy = h.host.__CONSORSOFFICE_DIALOG_LAZY__;
  const keyTarget = (letter) => lazy.resolveAccessKey(dlg, letter)?.target?.id;
  assert.equal(keyTarget("p"), "btn-sheet-link-tip-web");
  const lookinTrigger = dlg.querySelector('.custom-select[data-select-id="sheet-link-lookin"] .custom-select-trigger');
  assert.ok(lookinTrigger, "찾는 위치(L) resolves to the look-in combo trigger");
  assert.equal(lazy.resolveAccessKey(dlg, "l")?.target === lookinTrigger, true);
  assert.equal(keyTarget("o"), "btn-sheet-link-bookmark");
  assert.equal(keyTarget("u"), "sheet-link-place-folder");
  assert.equal(keyTarget("b"), "sheet-link-place-pages");
  assert.equal(keyTarget("c"), "sheet-link-place-files");
  const entries = byId(h, "sheet-link-web-entries");
  assert.equal(entries.getAttribute("role"), "listbox");
  assert.equal(entries.getAttribute("tabindex"), "0", "the places list is focusable as a listbox");
  const placeLabels = {
    "sheet-link-place-folder": "현재 폴더(U)",
    "sheet-link-place-pages": "열어 본 웹 페이지(B)",
    "sheet-link-place-files": "최근에 사용한 파일(C)",
  };
  for (const [id, text] of Object.entries(placeLabels)) {
    assert.equal(byId(h, id).textContent, text);
    assert.equal(byId(h, id).getAttribute("aria-controls"), "sheet-link-web-entries");
  }
  assert.equal(byId(h, "btn-sheet-link-file-search").disabled, false, "파일 위치 찾기 is enabled (PD-1080)");
  byId(h, "sheet-link-tab-email").click();
  assert.equal(keyTarget("p"), "btn-sheet-link-tip-email");
  assert.equal(keyTarget("c"), "sheet-link-email-recent");
  const recentLabel = byId(h, "sheet-link-email-recent-label");
  assert.equal(recentLabel.textContent.trim(), "최근에 사용한 전자 메일 주소(C):");
  const recent = byId(h, "sheet-link-email-recent");
  assert.equal(recent.getAttribute("role"), "listbox");
  assert.equal(recent.getAttribute("aria-labelledby"), "sheet-link-email-recent-label");
  assert.equal(recent.getAttribute("data-accesskey"), "c");
  assert.equal(dlg.querySelectorAll(".dialog-tab").length, 4);
  assert.equal(dlg.textContent.includes("새 문서 만들기"), true, "the new-document target is implemented (PD-1071)");
  assert.equal(lazy.resolveAccessKey(dlg, "n")?.target, byId(h, "sheet-link-tab-new"));
  assert.equal(dlg.querySelectorAll(".dialog-key").length, 24, "each access key letter is underlined through .dialog-key");
  assert.match(SHELL_CSS, /\.tool-dialog \.dialog-key \{ text-decoration: underline; \}/);
  dlg.close();
});

test("PD-1071 화면 설명(P)… edits the link's screen tip, shows it on the cell, saves it and clears it", async () => {
  const h = await openSheet(memoryStorage());
  const cell = await selectCell(h, "A1");
  await openDialog(h);
  byId(h, "sheet-link-address").value = URL_A;
  h.userClick(byId(h, "btn-sheet-link-tip-web"));
  await flushAsyncTurns(8);
  const tipDialog = byId(h, "sheet-link-tip-dialog");
  assert.equal(tipDialog.open, true, "화면 설명(P)… opens the screen tip dialog");
  assert.equal(byId(h, "sheet-link-tip-dialog-title").textContent, "화면 설명");
  assert.equal(tipDialog.querySelector('label[for="sheet-link-tip-text"]').textContent.trim(), "화면 설명 텍스트(T):");
  assert.equal(tipDialog.querySelectorAll(".dialog-key").length, 1);
  assert.equal(byId(h, "sheet-link-tip-text").getAttribute("maxlength"), "255");
  assert.equal(byId(h, "sheet-link-tip-text").getAttribute("data-accesskey"), "t");
  assert.equal(byId(h, "sheet-link-tip-text").value, "");
  byId(h, "sheet-link-tip-text").value = "설명 텍스트";
  h.userClick(byId(h, "btn-sheet-link-tip-ok"));
  await flushAsyncTurns(8);
  assert.equal(tipDialog.open, false);
  assert.equal(byId(h, "sheet-link-dialog").open, true, "the hyperlink dialog stays open");
  await apply(h);
  assert.equal(cell.dataset.link, "external");
  assert.equal(cell.getAttribute("title"), "설명 텍스트", "the screen tip comes before the address");
  let payload = await save(h);
  let link = payload.sheets[0].links.find((item) => item.ref === "A1");
  assert.equal(link.tip, "설명 텍스트", "the screen tip is saved on the link");

  await openDialog(h);
  assert.equal(byId(h, "sheet-link-dialog-title").textContent, "하이퍼링크 편집");
  h.userClick(byId(h, "btn-sheet-link-tip-web"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "sheet-link-tip-text").value, "설명 텍스트", "reopening shows the edited tip");
  byId(h, "sheet-link-tip-text").value = "";
  h.userClick(byId(h, "btn-sheet-link-tip-ok"));
  await flushAsyncTurns(8);
  await apply(h);
  assert.equal(cell.getAttribute("title"), URL_A, "an empty tip falls back to the address");
  payload = await save(h);
  link = payload.sheets[0].links.find((item) => item.ref === "A1");
  assert.equal(Object.hasOwn(link, "tip"), false, "clearing the tip removes it from the saved link");
});

test("PD-1071 recent e-mail addresses persist, fill the fields and order newest first without duplicates", async () => {
  const storage = memoryStorage();
  const h = await openSheet(storage);
  await selectCell(h, "A1");
  await openDialog(h);
  byId(h, "sheet-link-tab-email").click();
  byId(h, "sheet-link-email-address").value = "me@example.com";
  byId(h, "sheet-link-email-subject").value = "안녕";
  await apply(h);
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_EMAILS)), ["mailto:me@example.com?subject=안녕"]);
  assert.equal(storage.getItem(RECENT_PAGES), null);
  assert.equal(storage.getItem(RECENT_FILES), null);

  await selectCell(h, "A2");
  await openDialog(h);
  byId(h, "sheet-link-tab-email").click();
  let recent = byId(h, "sheet-link-email-recent");
  assert.deepEqual([...recent.children].map((li) => [li.dataset.value, li.textContent, li.getAttribute("role")]), [
    ["mailto:me@example.com?subject=안녕", "mailto:me@example.com?subject=안녕", "option"],
  ]);
  h.userClick(recent.children[0]);
  assert.equal(byId(h, "sheet-link-email-address").value, "me@example.com");
  assert.equal(byId(h, "sheet-link-email-subject").value, "안녕");
  assert.equal(recent.children[0].getAttribute("aria-selected"), "true");
  byId(h, "sheet-link-email-subject").value = "둘째";
  await apply(h);
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_EMAILS)), [
    "mailto:me@example.com?subject=둘째",
    "mailto:me@example.com?subject=안녕",
  ]);

  const other = await openSheet(storage);
  await openDialog(other);
  byId(other, "sheet-link-tab-email").click();
  recent = byId(other, "sheet-link-email-recent");
  assert.deepEqual([...recent.children].map((li) => li.dataset.value), [
    "mailto:me@example.com?subject=둘째",
    "mailto:me@example.com?subject=안녕",
  ], "a second window reads the stored list");
  other.userClick(recent.children[1]);
  await apply(other);
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_EMAILS)), [
    "mailto:me@example.com?subject=안녕",
    "mailto:me@example.com?subject=둘째",
  ], "using a recent entry again moves it to the front");

  await openDialog(other);
  byId(other, "sheet-link-tab-email").click();
  recent = byId(other, "sheet-link-email-recent");
  other.userClick(recent.children[0]);
  key(other, recent, "Delete");
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_EMAILS)), ["mailto:me@example.com?subject=둘째"]);
  assert.deepEqual([...recent.children].map((li) => li.dataset.value), ["mailto:me@example.com?subject=둘째"]);
  assert.equal(recent.children[0].getAttribute("aria-selected"), "true", "deleting keeps a neighbour selected");
});

test("PD-1071 recent lists drop unsafe or wrong-kind entries, keep eight and work without storage", async () => {
  const storedEmails = JSON.stringify([
    "mailto:a@example.com", "https://example.com/", "mailto:b@example.com", "not a target",
    "mailto:a@example.com", "mailto:c@example.com", "mailto:d@example.com", "mailto:e@example.com",
    "mailto:f@example.com", "mailto:g@example.com", "mailto:h@example.com", "mailto:i@example.com", 5,
  ]);
  const storedPages = JSON.stringify([
    "https://a.example/1", "file:///Users/me/a.xlsx", "mailto:me@example.com", "javascript:alert(1)",
    "https://a.example/1", "https://a.example/2", "https://a.example/3", "https://a.example/4",
    "https://a.example/5", "https://a.example/6", "https://a.example/7", "https://a.example/8", "https://a.example/9",
  ]);
  const storedFiles = JSON.stringify([
    "file:///Users/me/a.xlsx", "file://server/share/a.xlsx", "file:///Users/me/a/../b.xlsx", "https://a.example/",
    "file:///Users/me/a.xlsx", "file:///Users/me/b.xlsx", "file:///Users/me/c.xlsx", "file:///Users/me/d.xlsx",
    "file:///Users/me/e.xlsx", "file:///Users/me/f.xlsx", "file:///Users/me/g.xlsx", "file:///Users/me/h.xlsx",
    "file:///Users/me/i.xlsx",
  ]);
  const h = await openSheet(memoryStorage({ [RECENT_EMAILS]: storedEmails, [RECENT_PAGES]: storedPages, [RECENT_FILES]: storedFiles }));
  await openDialog(h);
  assert.deepEqual(valuesOf(byId(h, "sheet-link-web-entries")), [
    "file:///Users/me/a.xlsx", "file:///Users/me/b.xlsx", "file:///Users/me/c.xlsx", "file:///Users/me/d.xlsx",
    "file:///Users/me/e.xlsx", "file:///Users/me/f.xlsx", "file:///Users/me/g.xlsx", "file:///Users/me/h.xlsx",
  ], "현재 폴더 holds the files of the chosen folder");
  byId(h, "sheet-link-place-pages").click();
  assert.deepEqual(valuesOf(byId(h, "sheet-link-web-entries")), [
    "https://a.example/1", "https://a.example/2", "https://a.example/3", "https://a.example/4",
    "https://a.example/5", "https://a.example/6", "https://a.example/7", "https://a.example/8",
  ], "열어 본 웹 페이지 holds the stored pages");
  byId(h, "sheet-link-place-files").click();
  assert.deepEqual(valuesOf(byId(h, "sheet-link-web-entries")), [
    "file:///Users/me/a.xlsx", "file:///Users/me/b.xlsx", "file:///Users/me/c.xlsx", "file:///Users/me/d.xlsx",
    "file:///Users/me/e.xlsx", "file:///Users/me/f.xlsx", "file:///Users/me/g.xlsx", "file:///Users/me/h.xlsx",
  ], "최근에 사용한 파일 holds the stored files");
  byId(h, "sheet-link-tab-email").click();
  assert.deepEqual(valuesOf(byId(h, "sheet-link-email-recent")), [
    "mailto:a@example.com", "mailto:b@example.com", "mailto:c@example.com", "mailto:d@example.com",
    "mailto:e@example.com", "mailto:f@example.com", "mailto:g@example.com", "mailto:h@example.com",
  ]);
  byId(h, "sheet-link-dialog").close();

  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  const offline = await openSheet(broken);
  await selectCell(offline, "A1");
  await openDialog(offline);
  byId(offline, "sheet-link-tab-email").click();
  byId(offline, "sheet-link-email-address").value = "me@example.com";
  await apply(offline);
  await selectCell(offline, "A2");
  await openDialog(offline);
  byId(offline, "sheet-link-tab-email").click();
  assert.deepEqual(valuesOf(byId(offline, "sheet-link-email-recent")), [
    "mailto:me@example.com",
  ], "blocked storage still remembers the address for this window");
  byId(offline, "sheet-link-dialog").close();

  await selectCell(offline, "A3");
  await openDialog(offline);
  byId(offline, "sheet-link-address").value = URL_A;
  await apply(offline);
  await selectCell(offline, "A4");
  await openDialog(offline);
  byId(offline, "sheet-link-address").value = FILE_A;
  await apply(offline);
  await selectCell(offline, "A5");
  await openDialog(offline);
  assert.deepEqual(valuesOf(byId(offline, "sheet-link-web-entries")), [FILE_A]);
  byId(offline, "sheet-link-place-pages").click();
  assert.deepEqual(valuesOf(byId(offline, "sheet-link-web-entries")), [URL_A]);
});

test("PD-1071 recent web pages and files persist newest first, fill 주소(E) and delete with the keyboard", async () => {
  const storage = memoryStorage();
  const h = await openSheet(storage);
  const enter = async (ref, value) => {
    await selectCell(h, ref);
    await openDialog(h);
    byId(h, "sheet-link-address").value = value;
    byId(h, "sheet-link-address").dispatchEvent({ type: "input", target: byId(h, "sheet-link-address") });
    await apply(h);
  };
  await enter("A1", URL_A);
  await enter("A2", "https://example.com/b");
  await enter("A3", FILE_A);
  await enter("A4", "file:///Users/me/Budget.xlsx");
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_PAGES)), ["https://example.com/b", URL_A]);
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_FILES)), ["file:///Users/me/Budget.xlsx", FILE_A]);
  assert.equal(storage.getItem(RECENT_EMAILS), null);

  const other = await openSheet(storage);
  await openDialog(other);
  const entries = byId(other, "sheet-link-web-entries");
  const lookin = byId(other, "sheet-link-lookin");
  const address = byId(other, "sheet-link-address");
  assert.equal(lookin.value, "Users/me", "찾는 위치 starts on the folder of the remembered files");
  assert.equal([...lookin.querySelectorAll("option")].find((o) => o.value === lookin.value)?.textContent, "me");
  assert.deepEqual(valuesOf(entries), ["file:///Users/me/Budget.xlsx", FILE_A], "현재 폴더 lists the folder's recent files");
  other.userClick(byId(other, "sheet-link-place-pages"));
  assert.deepEqual(valuesOf(entries), ["https://example.com/b", URL_A]);
  const pages = entries;
  other.userClick(pages.children[1]);
  assert.equal(address.value, URL_A);
  assert.equal(pages.children[1].getAttribute("aria-selected"), "true");
  key(other, pages, "Home");
  assert.equal(address.value, "https://example.com/b", "Home selects the first recent page");
  assert.equal(pages.children[0].getAttribute("aria-selected"), "true");
  assert.equal(other.document.activeElement === pages.children[0], true);
  key(other, pages, "End");
  assert.equal(address.value, URL_A, "End selects the last recent page");
  key(other, pages, "ArrowUp");
  assert.equal(address.value, "https://example.com/b");
  key(other, pages, "ArrowDown");
  assert.equal(address.value, URL_A);
  address.value = "https://elsewhere.example/";
  key(other, pages, " ");
  assert.equal(address.value, URL_A, "Space chooses the selected option");
  key(other, pages, "Home");
  key(other, pages, "Delete");
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_PAGES)), [URL_A]);
  assert.deepEqual(valuesOf(pages), [URL_A]);
  assert.equal(pages.children[0].getAttribute("aria-selected"), "true");
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_FILES)), ["file:///Users/me/Budget.xlsx", FILE_A], "deleting a page leaves files alone");

  other.userClick(byId(other, "sheet-link-place-files"));
  assert.deepEqual(valuesOf(entries), ["file:///Users/me/Budget.xlsx", FILE_A]);
  other.userClick(entries.children[0]);
  assert.equal(address.value, "file:///Users/me/Budget.xlsx");
  assert.equal(byId(other, "btn-sheet-link-preview").disabled, true, "a local file target disables the web preview");
  key(other, entries, "ArrowDown");
  assert.equal(address.value, FILE_A);
  key(other, entries, "Backspace");
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_FILES)), ["file:///Users/me/Budget.xlsx"]);
  assert.deepEqual(valuesOf(entries), ["file:///Users/me/Budget.xlsx"]);
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_PAGES)), [URL_A], "deleting a file leaves pages alone");
  address.value = URL_A;
  address.dispatchEvent({ type: "input", target: address });
  assert.equal(byId(other, "btn-sheet-link-preview").disabled, false, "a web target enables the preview");
  address.value = FILE_A;
  address.dispatchEvent({ type: "input", target: address });
  assert.equal(byId(other, "btn-sheet-link-preview").disabled, true);
  byId(other, "sheet-link-dialog").close();
});

test("PD-1071 document target list follows the arrow keys and chooses its sheet or name", async () => {
  const h = await openSheet(memoryStorage());
  await openDialog(h);
  byId(h, "sheet-link-tab-doc").click();
  const list = byId(h, "sheet-link-list");
  const options = () => [...list.children].filter((li) => li.dataset.kind);
  assert.ok(options().length >= 2, "the demo workbook lists at least two targets");
  assert.equal(list.children[0].className, "sheet-link-group");
  assert.equal(list.children[0].textContent, "셀 참조", "the sheet targets have a 셀 참조 group heading");
  const selected = () => options().find((li) => li.getAttribute("aria-selected") === "true");
  const first = options()[0];
  assert.equal(selected()?.dataset.kind, "sheet", "the active sheet starts selected");
  const sheetSelect = byId(h, "sheet-link-sheet");
  assert.equal(sheetSelect.value, selected().dataset.value);
  key(h, list, "ArrowDown");
  assert.equal(selected() === options()[1], true);
  assert.equal(h.document.activeElement === options()[1], true);
  if (selected().dataset.kind === "sheet") assert.equal(sheetSelect.value, selected().dataset.value);
  else assert.equal(byId(h, "sheet-link-ref").value, selected().dataset.value);
  key(h, list, "Home");
  assert.equal(selected() === first, true);
  assert.equal(sheetSelect.value, first.dataset.value);
  key(h, list, "End");
  assert.equal(selected() === options()[options().length - 1], true);
  key(h, list, "Enter");
  if (selected().dataset.kind === "name") assert.equal(byId(h, "sheet-link-ref").value, selected().dataset.value);
  key(h, list, "Delete");
  assert.equal(options().length >= 2, true, "Delete does not remove workbook targets");
  byId(h, "sheet-link-dialog").close();
});

test("PD-1080 찾는 위치 groups files by folder, follows the combo and 한 수준 위로, and keeps 현재 폴더 entries on Delete", async () => {
  const h = await openSheet(memoryStorage({
    [RECENT_FILES]: JSON.stringify(["file:///Users/me/a.xlsx", "file:///Users/me/Work/b.xlsx"]),
  }));
  await openDialog(h);
  const sel = byId(h, "sheet-link-lookin");
  const entries = byId(h, "sheet-link-web-entries");
  assert.deepEqual([...sel.querySelectorAll("option")].map((o) => [o.value, o.textContent]), [
    ["Users/me", "me"],
    ["Users/me/Work", "Work"],
  ]);
  assert.equal(sel.value, "Users/me");
  assert.equal(byId(h, "sheet-link-place-folder").getAttribute("aria-selected"), "true");
  assert.deepEqual(valuesOf(entries), ["file:///Users/me/a.xlsx"]);

  sel.value = "Users/me/Work";
  sel.dispatchEvent({ type: "change", target: sel });
  assert.deepEqual(valuesOf(entries), ["file:///Users/me/Work/b.xlsx"], "choosing a folder shows only its files");
  h.userClick(entries.children[0]);
  assert.equal(byId(h, "sheet-link-address").value, "file:///Users/me/Work/b.xlsx");
  key(h, entries, "Delete");
  assert.deepEqual(valuesOf(entries), ["file:///Users/me/Work/b.xlsx"], "현재 폴더 keeps its files on Delete");

  h.userClick(byId(h, "btn-sheet-link-up"));
  assert.equal(sel.value, "Users/me", "한 수준 위로 moves to the parent folder");
  assert.deepEqual(valuesOf(entries), ["file:///Users/me/a.xlsx"]);

  byId(h, "sheet-link-place-pages").click();
  assert.equal(byId(h, "sheet-link-place-pages").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "sheet-link-place-folder").getAttribute("aria-selected"), "false");
  assert.deepEqual(valuesOf(entries), []);
  byId(h, "sheet-link-place-files").click();
  assert.deepEqual(valuesOf(entries), ["file:///Users/me/a.xlsx", "file:///Users/me/Work/b.xlsx"]);

  byId(h, "sheet-link-dialog").close();
  const bare = await openSheet(memoryStorage());
  await openDialog(bare);
  const bareSel = byId(bare, "sheet-link-lookin");
  assert.deepEqual([...bareSel.querySelectorAll("option")].map((o) => [o.value, o.textContent]), [["", "현재 폴더"]], "no remembered files shows 현재 폴더");
  assert.deepEqual(valuesOf(byId(bare, "sheet-link-web-entries")), []);
  byId(bare, "sheet-link-dialog").close();
  const dup = await openSheet(memoryStorage({
    [RECENT_FILES]: JSON.stringify(["file:///Users/a/Work/a.xlsx", "file:///Users/b/Work/b.xlsx"]),
  }));
  await openDialog(dup);
  assert.deepEqual([...byId(dup, "sheet-link-lookin").querySelectorAll("option")].map((o) => [o.value, o.textContent]), [
    ["Users/a/Work", "a/Work"],
    ["Users/b/Work", "b/Work"],
  ], "folders with the same tail keep a parent segment to tell them apart");
  byId(dup, "sheet-link-dialog").close();
});

test("PD-1080 책갈피(O)… lists the defined names and puts the chosen #name into 주소(E)", async () => {
  const h = await openSheet(memoryStorage());
  const names = h.host.__CONSORSOFFICE_SHEET_NAMES__;
  names.replaceAll([], true);
  await selectCell(h, "A9");
  await openDialog(h);
  h.userClick(byId(h, "btn-sheet-link-bookmark"));
  await flushAsyncTurns(12);
  const bookmark = byId(h, "sheet-link-bookmark-dialog");
  assert.equal(bookmark.open, true, "책갈피(O)… opens the bookmark dialog");
  assert.equal(byId(h, "btn-sheet-link-bookmark-ok").disabled, true, "no defined names disables 확인");
  assert.equal(byId(h, "sheet-link-bookmark-note").hidden, false, "the empty note is shown");
  assert.equal(byId(h, "sheet-link-bookmark-list").children.length, 0);
  bookmark.close();
  await flushAsyncTurns(6);

  names.replaceAll([
    { name: "목표", refersTo: "Sheet1!$A$1:$A$5" },
    { name: "예산", refersTo: "Sheet1!$B$2" },
  ], true);
  h.userClick(byId(h, "btn-sheet-link-bookmark"));
  await flushAsyncTurns(12);
  const list = byId(h, "sheet-link-bookmark-list");
  assert.deepEqual(valuesOf(list), ["목표", "예산"], "the list holds the workbook's defined names");
  assert.equal(byId(h, "btn-sheet-link-bookmark-ok").disabled, false);
  assert.equal(byId(h, "sheet-link-bookmark-note").hidden, true);
  h.userClick(list.children[1]);
  assert.equal(list.children[1].getAttribute("aria-selected"), "true");
  h.userClick(byId(h, "btn-sheet-link-bookmark-ok"));
  await flushAsyncTurns(12);
  assert.equal(bookmark.open, false);
  assert.equal(byId(h, "sheet-link-address").value, "#예산", "확인 puts the chosen #name into 주소(E)");
  assert.equal(byId(h, "sheet-link-dialog").open, true, "the hyperlink dialog stays open");
  await apply(h);
  assert.equal(byId(h, "sheet-link-dialog").open, false);
  const cell = h.document.querySelector('#pane-sheet td[data-cell="A9"]');
  assert.equal(cell.dataset.link, "internal");
  assert.equal(cell.textContent, "예산", "the cell text is the defined name");
});

test("PD-1080 파일 위치 찾기 asks the shell for a local file, fills 주소(E) and 표시할 텍스트(T), and saves the link", async () => {
  const h = await openSheet(memoryStorage());
  const calls = [];
  const picked = { value: { status: "chosen", target: "file:///Users/me/Report.xlsx", name: "Report.xlsx" } };
  h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
    isAvailable: () => true,
    openLink: async () => {},
    openFileLink: async () => {},
    pickFileLink: async () => {
      calls.push("pick");
      return picked.value;
    },
  };
  await selectCell(h, "A9");
  await openDialog(h);
  const address = byId(h, "sheet-link-address");
  const label = byId(h, "sheet-link-text");
  assert.equal(byId(h, "btn-sheet-link-file-search").disabled, false);
  h.userClick(byId(h, "btn-sheet-link-file-search"));
  await flushAsyncTurns(12);
  assert.deepEqual(calls, ["pick"]);
  assert.equal(address.value, "file:///Users/me/Report.xlsx");
  assert.equal(label.value, "Report.xlsx", "an empty 표시할 텍스트(T) takes the file name");
  assert.equal(byId(h, "sheet-link-lookin").value, "Users/me", "찾는 위치 follows the picked file's folder");

  address.value = "https://example.com/";
  h.userClick(byId(h, "btn-sheet-link-file-search"));
  await flushAsyncTurns(12);
  assert.equal(address.value, "file:///Users/me/Report.xlsx", "a second pick replaces the address");
  assert.equal(label.value, "Report.xlsx", "a filled 표시할 텍스트(T) is kept");
  picked.value = { status: "cancelled" };
  address.value = "https://example.com/";
  h.userClick(byId(h, "btn-sheet-link-file-search"));
  await flushAsyncTurns(12);
  assert.equal(address.value, "https://example.com/", "a cancelled picker leaves the fields alone");
  picked.value = { status: "chosen", target: "file:///Users/me/Report.xlsx", name: "Report.xlsx" };
  h.userClick(byId(h, "btn-sheet-link-file-search"));
  await flushAsyncTurns(12);
  await apply(h);
  const cell = h.document.querySelector('#pane-sheet td[data-cell="A9"]');
  assert.equal(cell.dataset.link, "external");
  assert.equal(cell.textContent, "Report.xlsx");
  const payload = await save(h);
  assert.deepEqual(payload.sheets[0].links.find((item) => item.ref === "A9"), { ref: "A9", target: "file:///Users/me/Report.xlsx" });
});

test("PD-1071 layout tokens, markup, policy, parity, design system and weights stay in sync", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-slink-dialog-width"), 415);
  assert.equal(tokenPx(tokens, "--modal-slink-dialog-height"), 374);
  assert.equal(tokenPx(tokens, "--modal-slink-row4-top"), 183);
  assert.equal(tokenPx(tokens, "--modal-slink-recent-height"), 58);
  assert.equal(tokenPx(tokens, "--modal-slink-email-height"), 266);
  assert.equal(tokenPx(tokens, "--modal-slink-web-height"), 266);
  assert.equal(tokenPx(tokens, "--modal-slink-new-height"), 266);
  assert.equal(tokenPx(tokens, "--modal-slink-web-row2-top"), 57);
  assert.equal(tokenPx(tokens, "--modal-slink-lookin-width"), 205);
  assert.equal(tokenPx(tokens, "--modal-slink-lookin-icons-top"), 86);
  assert.equal(tokenPx(tokens, "--modal-slink-places-top"), 114);
  assert.equal(tokenPx(tokens, "--modal-slink-places-width"), 183);
  assert.equal(tokenPx(tokens, "--modal-slink-places-height"), 95);
  assert.equal(tokenPx(tokens, "--modal-slink-places-cats-width"), 78);
  assert.equal(tokenPx(tokens, "--modal-slink-bookmark-width"), 88);
  assert.equal(tokenPx(tokens, "--modal-slink-address-label-top"), 217);
  assert.equal(tokenPx(tokens, "--modal-slink-address-input-top"), 242);
  assert.equal(tokenPx(tokens, "--modal-slink-bookmark-dialog-width"), 280);
  assert.equal(tokenPx(tokens, "--modal-slink-bookmark-list-height"), 96);
  assert.equal(tokens.has("--modal-slink-pages-top"), false);
  assert.equal(tokens.has("--modal-slink-files-top"), false);
  assert.equal(tokens.has("--modal-slink-web-recent-height"), false);
  assert.equal(tokenPx(tokens, "--modal-slink-tip-width"), 88);
  assert.equal(tokenPx(tokens, "--modal-slink-tip-gap"), 6);
  assert.equal(tokenPx(tokens, "--modal-slink-tip-dialog-width"), 280);
  assert.match(SHELL_CSS, /#sheet-link-dialog #btn-sheet-link-tip-email \{[^}]*width:\s*var\(--modal-slink-tip-width\);/);
  assert.match(SHELL_CSS, /#sheet-link-dialog #sheet-link-email-recent \{[^}]*height:\s*var\(--modal-slink-recent-height\);/);
  assert.match(SHELL_CSS, /#sheet-link-dialog \.sheet-link-places \{[^}]*height:\s*var\(--modal-slink-places-height\);/);
  assert.match(SHELL_CSS, /#sheet-link-dialog #sheet-link-web-entries \{[^}]*height:\s*100%;/);
  assert.match(SHELL_CSS, /#sheet-link-bookmark-dialog #sheet-link-bookmark-list \{[^}]*height:\s*var\(--modal-slink-bookmark-list-height\);/);
  assert.match(SHELL_CSS, /#sheet-link-tip-dialog \.dialog-text-input \{[^}]*flex:\s*1 1 auto;/);
  for (const id of [
    "sheet-link-email-recent", "sheet-link-web-places", "sheet-link-web-entries", "sheet-link-lookin",
    "sheet-link-place-folder", "sheet-link-place-pages", "sheet-link-place-files", "btn-sheet-link-bookmark",
    "sheet-link-bookmark-dialog", "sheet-link-bookmark-list", "btn-sheet-link-bookmark-ok", "sheet-link-tip-text",
    "btn-sheet-link-tip-web", "btn-sheet-link-tip-doc", "btn-sheet-link-tip-new", "btn-sheet-link-tip-email",
    "sheet-link-tab-new", "sheet-link-pane-new",
  ]) assert.ok(INDEX_HTML.includes(`id="${id}"`), id);
  assert.ok(INDEX_HTML.includes('for="sheet-link-lookin"'));
  assert.equal(INDEX_HTML.includes("sheet-link-web-pages-label"), false);
  assert.equal(INDEX_HTML.includes("sheet-link-web-files-label"), false);
  assert.match(POLICY, /^## PD-1071: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1071`\)\*\*/);
  assert.match(POLICY, /최근에 사용한 전자 메일 주소/);
  assert.match(POLICY, /열어 본 페이지/);
  assert.match(POLICY, /최근에 사용한 파일/);
  assert.match(POLICY, /화면 설명/);
  assert.match(POLICY, /새 문서 만들기/);
  assert.match(POLICY, /1041~1070/);
  assert.match(POLICY, /^## PD-1080: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1080`\)\*\*/);
  assert.match(POLICY, /1072~1079/);
  assert.match(POLICY, /찾는 위치/);
  assert.match(POLICY, /책갈피/);
  assert.match(POLICY, /파일 위치 찾기/);
  assert.match(POLICY, /pick_file_link/);
  assert.match(DESIGN, /PD-1071/);
  assert.match(DESIGN, /PD-1080/);
  assert.match(PARITY, /PD-1071/);
  assert.match(PARITY, /PD-1080/);
  assert.ok(WEIGHTS["test-webui-modal-census-sheet-6-pd1071.mjs"] >= 1);
  assert.equal(Object.hasOwn(WEIGHTS, "test-webui-modal-census-sheet-6-pd1044.mjs"), false);
});
