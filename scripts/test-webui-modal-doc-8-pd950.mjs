import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 배치 23 1:1 재작업(PD-611, PD-950): DOC WordArt 갤러리·페이지 색·문서 개요(탐색) 대화상자를
// 참조 nib 프레임·문자열과 공식 구조에 맞춘다. 참조 대화상자 자원이 없는 페이지 색은 참조 앱 기준 자체 구성이다.

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));
const change = (h, id, value) => {
  const el = byId(h, id);
  el.value = String(value);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};

test("the three dialogs carry the reference size tokens and dialog rules", () => {
  for (const [token, value] of [
    ["--modal-wa-dialog-width", "221px"],
    ["--modal-wa-gallery-height", "133px"],
    ["--modal-wa-tile-width", "52px"],
    ["--modal-wa-tile-height", "54px"],
    ["--modal-wa-label-gap", "5px"],
    ["--modal-wa-label-width", "37px"],
    ["--modal-wa-label-height", "17px"],
    ["--modal-wa-label-font-size", "12px"],
    ["--modal-wa-label-end-inset", "1px"],
    ["--modal-wa-preview-size", "32px"],
    ["--modal-wa-preview-font-size", "10px"],
    ["--modal-pc-dialog-width", "360px"],
    ["--modal-pc-label-width", "52px"],
    ["--modal-pc-preview-height", "96px"],
    ["--modal-ol-dialog-width", "480px"],
    ["--modal-ol-list-height", "272px"],
    ["--modal-ol-row-height", "24px"],
    ["--modal-ol-font-size", "13px"],
    ["--modal-ol-pad-right", "36px"],
    ["--modal-ol-indent-1", "15px"],
    ["--modal-ol-indent-2", "28px"],
    ["--modal-ol-indent-3", "41px"],
    ["--modal-ol-indent-4", "54px"],
    ["--modal-ol-indent-5", "67px"],
    ["--modal-ol-indent-6", "80px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /\.tool-dialog \.dialog-row\s*\{[^}]*gap:\s*var\(--label-control-gap\)/);
  assert.match(shellCss, /\.tool-dialog \.dialog-label\s*\{[^}]*text-align:\s*right/);
  assert.match(shellCss, /#doc-wa-gallery\s*\{\s*width:\s*min\(var\(--modal-wa-dialog-width\)/);
  assert.match(shellCss, /#doc-wa-gallery \.dialog-wrap\s*\{[^}]*height:\s*var\(--modal-wa-gallery-height\)/);
  assert.match(shellCss, /#doc-wa-gallery #doc-wa-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*var\(--modal-wa-tile-width\)\)[^}]*row-gap:\s*0/);
  assert.match(shellCss, /#doc-wa-gallery \.slide-wa-label\s*\{[^}]*width:\s*var\(--modal-wa-label-width\)[^}]*height:\s*var\(--modal-wa-label-height\)[^}]*margin-right:\s*var\(--modal-wa-label-end-inset\)/);
  assert.match(shellCss, /#doc-page-color-dialog\s*\{\s*width:\s*min\(var\(--modal-pc-dialog-width\)/);
  assert.match(shellCss, /#doc-page-color-dialog \.dialog-label\s*\{[^}]*width:\s*var\(--modal-pc-label-width\)[^}]*min-width:\s*var\(--modal-pc-label-width\)/);
  assert.match(shellCss, /#doc-page-color-dialog \.dialog-color-host \.dialog-swatch\s*\{[^}]*grid-template-columns:\s*auto var\(--chevron-slot\)[^}]*gap:\s*0 var\(--picker-text-gap\)[^}]*width:\s*var\(--modal-doc-box-width-short\)[^}]*padding:\s*0 var\(--picker-padding-end\) 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\)/);
  assert.match(shellCss, /#doc-page-color-dialog \.dialog-swatch \.eo-chevron\s*\{\s*justify-self:\s*center/);
  assert.match(shellCss, /#outline-dialog\.doc-outline\s*\{\s*width:\s*min\(var\(--modal-ol-dialog-width\)/);
  assert.match(shellCss, /#outline-dialog\.doc-outline \.dialog-title, #outline-dialog\.doc-outline \.dialog-footer\s*\{\s*display:\s*none/);
});

test("WordArt gallery matches the 221×133 popup: no title/footer chrome, 52×54 tiles with 37×17 labels, Escape closes", async () => {
  const h = await createRunHarness([p("본문")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 2));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(6);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-wordart"), true);
  await flushAsyncTurns(4);
  const dialog = byId(h, "doc-wa-gallery");
  assert.equal(dialog.open, true);
  assert.equal(dialog.getAttribute("aria-label"), "WordArt");
  assert.equal(dialog.querySelector(".dialog-title"), null);
  assert.equal(dialog.querySelector(".dialog-footer"), null);
  const tiles = Array.from(byId(h, "doc-wa-grid").querySelectorAll(".slide-wa-style"));
  assert.equal(tiles.length, 15);
  assert.equal(tiles[0].getAttribute("aria-label"), h.host.__CONSORSOFFICE_SLIDE_WORDART__.STYLES[0].name);
  assert.equal(tiles[0].querySelector(".slide-wa-sample").textContent, "가나다");
  const label = tiles[0].querySelector(".slide-wa-label");
  assert.equal(label.textContent, "그림자");
  assert.equal(h.host.__CONSORSOFFICE_DOC_WORDART__.shortLabel(h.host.__CONSORSOFFICE_SLIDE_WORDART__.STYLES[0]), "그림자");
  assert.equal(tiles[5].querySelector(".slide-wa-label").textContent, "윤곽선");
  assert.equal(tiles[12].querySelector(".slide-wa-label").textContent, "네온");
  assert.equal(label.getAttribute("aria-hidden"), "true");
  assert.equal(tiles[0].dataset.style, "0");
  const esc = new Event("keydown", { bubbles: true });
  Object.defineProperty(esc, "key", { value: "Escape" });
  h.document.dispatchEvent(esc);
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);
});

test("페이지 색 uses 단색·그림 tabs, reference labels and 취소→확인 footer while keeping the hidden mode select", async () => {
  const h = await createRunHarness([p("본문")]);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("page:doc-page-color"), true);
  await flushAsyncTurns(4);
  const dialog = byId(h, "doc-page-color-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-pc-title").textContent, "페이지 색");
  assert.deepEqual(Array.from(dialog.querySelectorAll(".dialog-tabs .dialog-tab"), (el) => el.textContent.trim()), ["단색", "그림"]);
  assert.deepEqual(Array.from(dialog.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);
  assert.equal(byId(h, "doc-pc-pane-solid").hidden, false);
  assert.equal(byId(h, "doc-pc-pane-picture").hidden, true);
  assert.equal(dialog.querySelector("#doc-pc-color-row .dialog-label").textContent, "색(C):");
  const swatch = dialog.querySelector("#doc-pc-color-host .dialog-swatch");
  assert.equal(swatch.querySelectorAll(".eo-chevron").length, 1, "the page colour button uses one chevron-down slot");
  assert.equal(swatch.querySelector(".eo-chevron-up"), null);
  assert.equal(dialog.querySelectorAll(".custom-select-arrow").length, 0, "no double-chevron combo caret in this dialog");
  assert.equal(dialog.querySelectorAll(".eo-stepper, .dialog-unit").length, 0);

  h.userClick(byId(h, "doc-pc-tab-picture"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-pc-mode").value, "picture");
  assert.equal(byId(h, "doc-pc-pane-solid").hidden, true);
  assert.equal(byId(h, "doc-pc-pane-picture").hidden, false);
  assert.equal(byId(h, "doc-pc-tab-picture").classList.contains("active"), true);
  assert.equal(byId(h, "doc-pc-tab-picture").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "doc-pc-color-row").hidden, true);
  assert.equal(byId(h, "doc-pc-picture-row").hidden, false);
  assert.deepEqual(
    Array.from(dialog.querySelectorAll("#doc-pc-pane-picture .dialog-label"), (el) => el.textContent.trim()),
    ["그림 삽입:", "파일:", "보기:"],
  );
  assert.equal(byId(h, "btn-doc-pc-file").textContent.trim(), "파일…");

  const key = new Event("keydown", { bubbles: true });
  Object.defineProperty(key, "key", { value: "ArrowLeft" });
  byId(h, "doc-pc-tab-picture").dispatchEvent(key);
  assert.equal(byId(h, "doc-pc-mode").value, "solid");
  assert.equal(byId(h, "doc-pc-pane-solid").hidden, false);
  assert.equal(byId(h, "doc-pc-tab-solid").classList.contains("active"), true);

  change(h, "doc-pc-mode", "picture");
  assert.equal(byId(h, "doc-pc-pane-picture").hidden, false);
  assert.equal(byId(h, "doc-pc-tab-picture").getAttribute("aria-selected"), "true");
  h.userClick(dialog.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);
});

test("문서 개요(탐색) sets the 480px document outline class, heading levels and 24px rows without touching 탐색", async () => {
  const h = await createRunHarness([{ tag: "h1", children: ["1장 개요"] }, { tag: "h2", children: ["1.1 배경"] }, p("본문")]);
  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);
  const dialog = byId(h, "outline-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.classList.contains("doc-outline"), true);
  assert.equal(byId(h, "outline-dialog-title").textContent, "탐색");
  assert.equal(dialog.getAttribute("aria-label"), "탐색");
  assert.equal(byId(h, "doc-nav-tabs").hidden, false);
  const rows = Array.from(byId(h, "outline-list").querySelectorAll(".outline-item"));
  assert.deepEqual(rows.map((el) => el.textContent), ["1장 개요", "1.1 배경"]);
  assert.deepEqual(rows.map((el) => el.dataset.eoLevel), ["1", "2"]);
  assert.match(shellCss, /#outline-dialog\.doc-outline #outline-list[^}]*height:\s*100%/);
  assert.match(shellCss, /#outline-dialog\.doc-outline \.outline-item\s*\{[^}]*height:\s*var\(--modal-ol-row-height\)/);
  h.userClick(byId(h, "doc-nav-tab-results"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-pane-headings").hidden, true);
  assert.equal(byId(h, "doc-nav-pane-results").hidden, false);
  const esc = new Event("keydown", { bubbles: true });
  Object.defineProperty(esc, "key", { value: "Escape" });
  h.document.dispatchEvent(esc);
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);
});
