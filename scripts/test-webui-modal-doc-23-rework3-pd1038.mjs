import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p, rangeOf } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// 모달 전수 매칭 배치 23 재작업 3차 (PD-1038): WordArt 선택 텍스트 변환·푸터, 탐색 창 맨 위/결과 이동/
// 검색 단추/제목 상황 메뉴, 페이지 색 '색 선택' 대화상자, 기준 문서·가중치 등록.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const saved = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
const annotations = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
const rowLabels = (h, listId = "outline-list") =>
  Array.from(byId(h, listId).querySelectorAll(".outline-item")).map((el) => el.textContent);
const menuLabels = (h) => Array.from(byId(h, "doc-nav-menu").querySelectorAll(":scope > .md-item > .md-label, :scope > .md-sub > .md-label"), (el) => el.textContent);
const openNavMenu = (h, row) => {
  row.dispatchEvent({ type: "contextmenu", target: row, clientX: 40, clientY: 60, bubbles: true, cancelable: true });
};
const clickMenu = async (h, label) => {
  const row = Array.from(byId(h, "doc-nav-menu").querySelectorAll(".md-item")).find(
    (el) => el.querySelector(".md-label")?.textContent === label,
  );
  assert.ok(row, `menu item ${label} exists`);
  h.userClick(row);
  await flushAsyncTurns(4);
};

test("PD-1038 WordArt turns the selected text into WordArt in one undo step and uses the standard footer", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 1, text, 3));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(10);
  await run(h, "insert-wordart");
  const dialog = byId(h, "doc-wa-gallery");
  assert.equal(dialog.open, true);
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()),
    ["취소", "확인"],
  );
  const styles = h.host.__CONSORSOFFICE_SLIDE_WORDART__.STYLES;
  const tiles = Array.from(byId(h, "doc-wa-grid").querySelectorAll(".slide-wa-style"));
  assert.equal(tiles[0].getAttribute("aria-pressed"), "true", "the first style starts selected");
  const index = styles.findIndex((s) => s.outline && s.shadow);
  h.userClick(tiles[index]);
  await flushAsyncTurns(2);
  assert.equal(tiles[index].getAttribute("aria-pressed"), "true");
  assert.equal(tiles[0].getAttribute("aria-pressed"), "false");
  assert.equal(dialog.open, true, "choosing a tile keeps the gallery open");
  assert.equal(h.editor.querySelector(".eo-textbox"), null, "no WordArt before 확인");

  h.userClick(byId(h, "btn-doc-wa-ok"));
  await flushAsyncTurns(8);
  assert.equal(dialog.open, false);
  const box = h.editor.querySelector(".eo-textbox");
  assert.ok(box, "the text box is in the text");
  assert.equal(box.textContent, "문입", "the selected text becomes the WordArt text");
  const directText = () => Array.from(h.blocks[0].childNodes).filter((n) => n.nodeType === 3).map((n) => n.data).join("");
  assert.equal(directText(), "본니다", "the selected text is replaced");
  assert.equal(byId(h, "status-command-feedback").textContent, "WordArt 삽입 완료");
  const style = styles[index];
  const wordRun = saved(h)[0].textBoxes[0].paragraphs[0].runs[0];
  assert.equal(wordRun.sizeHalfPt, 80);
  assert.equal(wordRun.textFillColor, style.fill);
  assert.equal(wordRun.textOutlineColor, style.outline.color);
  assert.equal(wordRun.textShadow, true);

  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(8);
  assert.equal(h.editor.querySelector(".eo-textbox"), null, "one undo removes the WordArt box");
  assert.equal(h.blocks[0].textContent, "본문입니다", "one undo restores the selected text");
});

test("PD-1038 WordArt 취소 and Escape insert nothing", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 1, text, 3));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(10);
  await run(h, "insert-wordart");
  h.userClick(byId(h, "doc-wa-gallery").querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-wa-gallery").open, false);
  assert.equal(h.editor.querySelector(".eo-textbox"), null);
  assert.equal(h.blocks[0].textContent, "본문입니다");

  await run(h, "insert-wordart");
  const esc = new Event("keydown", { bubbles: true });
  Object.defineProperty(esc, "key", { value: "Escape" });
  h.document.dispatchEvent(esc);
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-wa-gallery").open, false);
  assert.equal(h.editor.querySelector(".eo-textbox"), null);
  assert.equal(h.blocks[0].textContent, "본문입니다");
});

test("PD-1038 navigation pane adds top button, result arrows, search button and the heading context menu", async () => {
  const h = await createRunHarness([
    { tag: "h1", children: ["1장 개요"] },
    { tag: "h2", children: ["1.1 배경"] },
    p("본문 본문"),
    { tag: "h1", children: ["2장 결론"] },
  ]);
  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);
  const dialog = byId(h, "outline-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-nav-top").hidden, false);
  assert.equal(byId(h, "doc-nav-top").getAttribute("data-icon"), "nav-jump-top");
  assert.equal(byId(h, "doc-nav-search-btn").getAttribute("data-icon"), "nav-search-options");
  assert.equal(byId(h, "doc-nav-search-btn").getAttribute("aria-label"), "검색 옵션");
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()),
    ["취소", "확인"],
  );

  const scrolled = [];
  h.editor.scrollIntoView = (opts) => scrolled.push(opts?.block);
  h.userClick(byId(h, "doc-nav-top"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-top").classList.contains("active"), true);
  assert.deepEqual(scrolled, ["start"]);
  assert.equal(Array.from(byId(h, "outline-list").querySelectorAll(".outline-item")).some((el) => el.classList.contains("active")), false);

  // Search button and Enter run the search; result arrows move the active match.
  const input = byId(h, "doc-nav-search-input");
  input.value = "본문";
  h.userClick(byId(h, "doc-nav-search-btn"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "2개 결과");
  assert.equal(byId(h, "doc-nav-search-prev").disabled, false);
  assert.equal(byId(h, "doc-nav-search-next").disabled, false);
  const resultRows = () => Array.from(byId(h, "doc-nav-search-list").querySelectorAll(".outline-item"));
  assert.deepEqual(resultRows().map((el) => el.classList.contains("active")), [true, false]);
  h.userClick(byId(h, "doc-nav-search-next"));
  await flushAsyncTurns(2);
  assert.deepEqual(resultRows().map((el) => el.classList.contains("active")), [false, true]);
  h.userClick(byId(h, "doc-nav-search-prev"));
  await flushAsyncTurns(2);
  assert.deepEqual(resultRows().map((el) => el.classList.contains("active")), [true, false]);
  input.value = "없는말";
  input.dispatchEvent({ type: "keydown", key: "Enter", target: input, bubbles: true, cancelable: true });
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "0개 결과");
  assert.equal(byId(h, "doc-nav-search-next").disabled, true);

  h.userClick(byId(h, "doc-nav-tab-headings"));
  await flushAsyncTurns(2);

  // Heading context menu: labels, disabled first entry on a level 1 heading, level down and undo.
  const rows = () => Array.from(byId(h, "outline-list").querySelectorAll(".outline-item"));
  openNavMenu(h, rows()[0]);
  assert.equal(byId(h, "doc-nav-menu").hidden, false);
  assert.deepEqual(menuLabels(h), [
    "수준 올리기(M)", "수준 내리기(T)", "앞에 새 제목 삽입(B)", "뒤에 새 제목 삽입(A)", "새 부제(U)",
    "삭제(D)", "제목 및 내용 선택(S)", "제목 및 내용 인쇄(P)", "모두 확장(E)", "모두 축소(C)", "제목 수준 표시(H)",
  ]);
  assert.equal(byId(h, "doc-nav-menu").querySelector(".md-item").getAttribute("aria-disabled"), "true");
  await clickMenu(h, "수준 내리기(T)");
  assert.equal(byId(h, "doc-nav-menu").hidden, true);
  assert.equal(h.editor.children[0].tagName, "H2");
  assert.equal(rows()[0].dataset.eoLevel, "2");
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(8);
  assert.equal(h.editor.children[0].tagName, "H1");
  assert.equal(rows()[0].dataset.eoLevel, "1");

  // Insert after the heading, delete it, and select the heading with its content.
  openNavMenu(h, rows()[0]);
  await clickMenu(h, "뒤에 새 제목 삽입(A)");
  assert.deepEqual(rowLabels(h), ["1장 개요", "새 제목", "1.1 배경", "2장 결론"]);
  assert.equal(h.editor.children[1].textContent, "새 제목");
  const selected = h.selection.getRangeAt(0);
  assert.equal(selected.startContainer.data, "새 제목");
  assert.equal(selected.startOffset, 0);
  assert.equal(selected.endOffset, 4);
  openNavMenu(h, rows()[1]);
  await clickMenu(h, "삭제(D)");
  assert.deepEqual(rowLabels(h), ["1장 개요", "1.1 배경", "2장 결론"]);
  openNavMenu(h, rows()[0]);
  await clickMenu(h, "제목 및 내용 선택(S)");
  const span = h.selection.getRangeAt(0);
  assert.equal(span.startContainer, h.editor.children[0]);
  assert.equal(span.startOffset, 0);
  assert.equal(span.endContainer, h.editor);
  assert.equal(span.endOffset, 3);

  // Collapse and expand all headings from the context menu.
  openNavMenu(h, rows()[0]);
  await clickMenu(h, "모두 축소(C)");
  assert.deepEqual(rowLabels(h), ["1장 개요", "2장 결론"]);
  openNavMenu(h, rows()[0]);
  await clickMenu(h, "모두 확장(E)");
  assert.deepEqual(rowLabels(h), ["1장 개요", "1.1 배경", "2장 결론"]);

  // Context menu closes on Escape and on outside mousedown; 확인 closes the pane.
  openNavMenu(h, rows()[0]);
  const esc = new Event("keydown", { bubbles: true, cancelable: true });
  Object.defineProperty(esc, "key", { value: "Escape" });
  h.document.dispatchEvent(esc);
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-menu").hidden, true);
  openNavMenu(h, rows()[0]);
  h.document.dispatchEvent({ type: "mousedown", target: h.editor, bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-menu").hidden, true);
  h.userClick(byId(h, "btn-outline-ok"));
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);
});

test("PD-1038 색 선택 dialog opened by 다른 색… edits and applies the page colour", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-color");
  const host = byId(h, "doc-pc-color-host");
  h.userClick(host.querySelector("[data-color-toggle]"));
  const panel = host.querySelector(".sb-hl-palette");
  assert.equal(panel.hidden, false);
  const more = Array.from(panel.querySelectorAll(".sb-hl-palette-actions button")).find((b) => b.textContent === "다른 색…");
  assert.ok(more, "the palette offers 다른 색…");
  h.userClick(more);
  await flushAsyncTurns(4);
  const dialog = byId(h, "doc-color-select-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-cs-title").textContent, "색 선택");
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()),
    ["취소", "확인"],
  );
  assert.equal(byId(h, "doc-cs-hex").value, "#ffffff");
  assert.equal(byId(h, "doc-cs-r").value, "255");
  assert.equal(byId(h, "doc-cs-g").value, "255");
  assert.equal(byId(h, "doc-cs-b").value, "255");

  const hex = byId(h, "doc-cs-hex");
  hex.value = "#123456";
  hex.dispatchEvent({ type: "input", target: hex, bubbles: true });
  assert.equal(byId(h, "doc-cs-r").value, "18");
  assert.equal(byId(h, "doc-cs-g").value, "52");
  assert.equal(byId(h, "doc-cs-b").value, "86");
  assert.equal(byId(h, "doc-cs-preview").style.background, "#123456");

  const r = byId(h, "doc-cs-r");
  r.value = "255";
  r.dispatchEvent({ type: "input", target: r, bubbles: true });
  assert.equal(byId(h, "doc-cs-hex").value, "#ff3456");
  assert.equal(byId(h, "doc-cs-preview").style.background, "#ff3456");

  // Cancel keeps the page colour unchanged.
  h.userClick(dialog.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);
  assert.equal(byId(h, "doc-pc-color").value, "#ffffff");

  h.userClick(host.querySelector("[data-color-toggle]"));
  h.userClick(Array.from(panel.querySelectorAll(".sb-hl-palette-actions button")).find((b) => b.textContent === "다른 색…"));
  await flushAsyncTurns(4);
  const hex2 = byId(h, "doc-cs-hex");
  hex2.value = "#ff3456";
  hex2.dispatchEvent({ type: "input", target: hex2, bubbles: true });
  h.userClick(byId(h, "btn-doc-cs-ok"));
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);
  assert.equal(byId(h, "doc-pc-color").value, "#ff3456");
  assert.equal(host.querySelector(".dialog-swatch-chip").style.getPropertyValue("--dialog-swatch"), "#ff3456");
  h.userClick(byId(h, "btn-doc-pc-ok"));
  await flushAsyncTurns(6);
  assert.equal(annotations(h).pageColor, "FF3456");
  assert.equal(h.editor.style.getPropertyValue("--doc-page-color"), "#FF3456");
});

test("PD-1038 policy entry, weight, vacant numbers and parity/design docs are registered", () => {
  assert.match(POLICY, /^## PD-1038:/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1038`\)\*\*/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-23-rework3-pd1038.mjs"]) && WEIGHTS["test-webui-modal-doc-23-rework3-pd1038.mjs"] >= 1);
  assert.equal((PARITY.match(/PD-1038/g) ?? []).length >= 3, true);
  assert.match(DESIGN_SYSTEM, /PD-1038/);
  for (let n = 1006; n <= 1037; n += 1) {
    if (n === 1010) continue;
    if (n === 1032 || n >= 1033) {
      assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), false, `PD-${n} is used, not vacant`);
    } else {
      assert.ok(KNOWN_VACANT_PD_NUMBERS.has(n), `PD-${n} is registered vacant`);
    }
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1010), false, "PD-1010 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1032), false, "PD-1032 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1038), false, "PD-1038 is used, not vacant");
  const shell = UI("shell.css");
  assert.match(shell, /#doc-color-select-dialog/);
  assert.match(shell, /#doc-nav-top/);
  assert.match(shell, /\.doc-nav-search-btn/);
});
