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
  assert.equal(lazy.resolveAccessKey(dlg, "p")?.target, byId(h, "btn-sheet-link-tip-web"));
  assert.equal(lazy.resolveAccessKey(dlg, "b")?.target, byId(h, "sheet-link-web-pages"));
  assert.equal(lazy.resolveAccessKey(dlg, "f")?.target, byId(h, "sheet-link-web-files"));
  const labels = { "sheet-link-web-pages": "열어 본 페이지(B):", "sheet-link-web-files": "최근에 사용한 파일(F):" };
  for (const [id, text] of Object.entries(labels)) {
    const list = byId(h, id);
    assert.equal(byId(h, `${id}-label`).textContent.trim(), text);
    assert.equal(list.getAttribute("role"), "listbox");
    assert.equal(list.getAttribute("aria-labelledby"), `${id}-label`);
    assert.equal(list.getAttribute("tabindex"), "0", `${id} is focusable as a listbox`);
    assert.equal(list.getAttribute("data-accesskey"), id === "sheet-link-web-pages" ? "b" : "f");
  }
  byId(h, "sheet-link-tab-email").click();
  assert.equal(lazy.resolveAccessKey(dlg, "p")?.target, byId(h, "btn-sheet-link-tip-email"));
  assert.equal(lazy.resolveAccessKey(dlg, "c")?.target, byId(h, "sheet-link-email-recent"));
  const recentLabel = byId(h, "sheet-link-email-recent-label");
  assert.equal(recentLabel.textContent.trim(), "최근에 사용한 전자 메일 주소(C):");
  const recent = byId(h, "sheet-link-email-recent");
  assert.equal(recent.getAttribute("role"), "listbox");
  assert.equal(recent.getAttribute("aria-labelledby"), "sheet-link-email-recent-label");
  assert.equal(recent.getAttribute("data-accesskey"), "c");
  assert.equal(dlg.querySelectorAll(".dialog-tab").length, 4);
  assert.equal(dlg.textContent.includes("새 문서 만들기"), true, "the new-document target is implemented (PD-1071)");
  assert.equal(lazy.resolveAccessKey(dlg, "n")?.target, byId(h, "sheet-link-tab-new"));
  assert.equal(dlg.querySelectorAll(".dialog-key").length, 21, "each access key letter is underlined through .dialog-key");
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
  assert.deepEqual(valuesOf(byId(h, "sheet-link-web-pages")), [
    "https://a.example/1", "https://a.example/2", "https://a.example/3", "https://a.example/4",
    "https://a.example/5", "https://a.example/6", "https://a.example/7", "https://a.example/8",
  ]);
  assert.deepEqual(valuesOf(byId(h, "sheet-link-web-files")), [
    "file:///Users/me/a.xlsx", "file:///Users/me/b.xlsx", "file:///Users/me/c.xlsx", "file:///Users/me/d.xlsx",
    "file:///Users/me/e.xlsx", "file:///Users/me/f.xlsx", "file:///Users/me/g.xlsx", "file:///Users/me/h.xlsx",
  ]);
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
  assert.deepEqual(valuesOf(byId(offline, "sheet-link-web-pages")), [URL_A]);
  assert.deepEqual(valuesOf(byId(offline, "sheet-link-web-files")), [FILE_A]);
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
  const pages = byId(other, "sheet-link-web-pages");
  const files = byId(other, "sheet-link-web-files");
  const address = byId(other, "sheet-link-address");
  assert.deepEqual(valuesOf(pages), ["https://example.com/b", URL_A]);
  assert.deepEqual(valuesOf(files), ["file:///Users/me/Budget.xlsx", FILE_A]);

  other.userClick(pages.children[1]);
  assert.equal(address.value, URL_A);
  assert.equal(pages.children[1].getAttribute("aria-selected"), "true");
  key(other, pages, "Home");
  assert.equal(address.value, "https://example.com/b", "Home selects the first recent page");
  assert.equal(pages.children[0].getAttribute("aria-selected"), "true");
  assert.equal(other.document.activeElement, pages.children[0]);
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

  other.userClick(files.children[0]);
  assert.equal(address.value, "file:///Users/me/Budget.xlsx");
  assert.equal(byId(other, "btn-sheet-link-preview").disabled, true, "a local file target disables the web preview");
  key(other, files, "ArrowDown");
  assert.equal(address.value, FILE_A);
  key(other, files, "Backspace");
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_FILES)), ["file:///Users/me/Budget.xlsx"]);
  assert.deepEqual(valuesOf(files), ["file:///Users/me/Budget.xlsx"]);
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
  assert.ok(list.children.length >= 2, "the demo workbook lists at least two targets");
  const selected = () => [...list.children].find((li) => li.getAttribute("aria-selected") === "true");
  const first = list.children[0];
  assert.equal(selected()?.dataset.kind, "sheet", "the active sheet starts selected");
  const sheetSelect = byId(h, "sheet-link-sheet");
  assert.equal(sheetSelect.value, selected().dataset.value);
  key(h, list, "ArrowDown");
  assert.equal(selected(), list.children[1]);
  assert.equal(h.document.activeElement, list.children[1]);
  if (selected().dataset.kind === "sheet") assert.equal(sheetSelect.value, selected().dataset.value);
  else assert.equal(byId(h, "sheet-link-ref").value, selected().dataset.value);
  key(h, list, "Home");
  assert.equal(selected(), first);
  assert.equal(sheetSelect.value, first.dataset.value);
  key(h, list, "End");
  assert.equal(selected(), list.children[list.children.length - 1]);
  key(h, list, "Enter");
  if (selected().dataset.kind === "name") assert.equal(byId(h, "sheet-link-ref").value, selected().dataset.value);
  key(h, list, "Delete");
  assert.equal(list.children.length >= 2, true, "Delete does not remove workbook targets");
  byId(h, "sheet-link-dialog").close();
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
  assert.equal(tokenPx(tokens, "--modal-slink-pages-top"), 122);
  assert.equal(tokenPx(tokens, "--modal-slink-files-top"), 191);
  assert.equal(tokenPx(tokens, "--modal-slink-web-recent-height"), 34);
  assert.equal(tokenPx(tokens, "--modal-slink-tip-width"), 88);
  assert.equal(tokenPx(tokens, "--modal-slink-tip-gap"), 6);
  assert.equal(tokenPx(tokens, "--modal-slink-tip-dialog-width"), 280);
  assert.match(SHELL_CSS, /#sheet-link-dialog #btn-sheet-link-tip-email \{[^}]*width:\s*var\(--modal-slink-tip-width\);/);
  assert.match(SHELL_CSS, /#sheet-link-dialog #sheet-link-email-recent \{[^}]*height:\s*var\(--modal-slink-recent-height\);/);
  assert.match(SHELL_CSS, /#sheet-link-dialog #sheet-link-web-pages \{[^}]*height:\s*var\(--modal-slink-web-recent-height\);/);
  assert.match(SHELL_CSS, /#sheet-link-dialog #sheet-link-web-files \{[^}]*height:\s*var\(--modal-slink-web-recent-height\);/);
  assert.match(SHELL_CSS, /#sheet-link-tip-dialog \.dialog-text-input \{[^}]*flex:\s*1 1 auto;/);
  for (const id of [
    "sheet-link-email-recent", "sheet-link-web-pages", "sheet-link-web-files", "sheet-link-tip-text",
    "btn-sheet-link-tip-web", "btn-sheet-link-tip-doc", "btn-sheet-link-tip-new", "btn-sheet-link-tip-email",
    "sheet-link-tab-new", "sheet-link-pane-new",
  ]) assert.ok(INDEX_HTML.includes(`id="${id}"`), id);
  assert.ok(INDEX_HTML.includes('id="sheet-link-web-pages-label"'));
  assert.ok(INDEX_HTML.includes('id="sheet-link-web-files-label"'));
  assert.match(POLICY, /^## PD-1071: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1071`\)\*\*/);
  assert.match(POLICY, /최근에 사용한 전자 메일 주소/);
  assert.match(POLICY, /열어 본 페이지/);
  assert.match(POLICY, /최근에 사용한 파일/);
  assert.match(POLICY, /화면 설명/);
  assert.match(POLICY, /새 문서 만들기/);
  assert.match(POLICY, /1041~1070/);
  assert.match(DESIGN, /PD-1071/);
  assert.match(PARITY, /PD-1071/);
  assert.ok(WEIGHTS["test-webui-modal-census-sheet-6-pd1071.mjs"] >= 1);
  assert.equal(Object.hasOwn(WEIGHTS, "test-webui-modal-census-sheet-6-pd1044.mjs"), false);
});
