import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p, rangeOf } from "./test-support/doc-run-harness.mjs";

// Pages reproduces the reference app's Korean wording in the shared web chrome: the toolbar, the link and style
// dialogs, and the table/paragraph formatting dialogs opened from the format sidebar and menus.

const openPages = async (content = [p("가나다라")]) => {
  const h = await createRunHarness(content);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  return h;
};

const openWord = async (content = [p("가나다라")]) => {
  const h = await createRunHarness(content);
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  return h;
};

const select = async (h, range) => {
  h.selection.removeAllRanges();
  h.selection.addRange(range);
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
};

const byId = (h, id) => h.document.getElementById(id);
const labelFor = (h, id) => {
  const input = h.document.getElementById(id);
  if (input?.closest?.("label")?.closest?.("#doc-style-edit-dialog")) return input.closest("label").textContent.trim();
  return h.document.querySelector(`#doc-style-edit-dialog label[for="${id}"]`)?.textContent;
};

test("Pages style bar and menus use the reference word-processor Korean names and order (PD-1097)", async () => {
  const h = await openPages();
  const d = h.document;
  assert.equal(byId(h, "doc-style-bar").getAttribute("aria-label"), "문단 및 글자 서식 도구줄");
  assert.equal(byId(h, "doc-style-select").getAttribute("aria-label"), "스타일 선택");
  assert.equal(byId(h, "doc-font-select").getAttribute("aria-label"), "글꼴 선택");
  assert.equal(byId(h, "btn-stylebar-bold").getAttribute("aria-label"), "굵게");
  assert.equal(byId(h, "btn-stylebar-italic").getAttribute("aria-label"), "기울임꼴");
  assert.equal(byId(h, "btn-stylebar-underline").getAttribute("aria-label"), "밑줄");
  assert.match(byId(h, "btn-stylebar-bold").getAttribute("title"), /^굵게 \(/);
  assert.equal(byId(h, "btn-stylebar-textcolor").getAttribute("title"), "글꼴 색");
  assert.equal(byId(h, "btn-stylebar-highlight").getAttribute("title"), "텍스트 강조 색");
  assert.equal(byId(h, "doc-font-size-input").getAttribute("aria-label"), "글꼴 크기");
  assert.equal(byId(h, "btn-align-justify").getAttribute("title"), "양쪽 맞춤");
  const titles = [...d.querySelectorAll(".studio-menubar > .menu-item")]
    .filter((menu) => !menu.hidden)
    .map((menu) => menu.querySelector(".menu-title").textContent);
  assert.deepEqual(titles, ["파일", "편집", "삽입", "서식", "정렬", "보기", "도구", "도움말"]);
  assert.equal(studioItem(d, "table-border-bg").querySelector(".md-label").textContent, "테두리 및 음영");
  assert.equal(studioItem(d, "table-cell-props").querySelector(".md-label").textContent, "표 속성");
});

test("Pages link dialog uses reference word-processor labels matching DOC (PD-1097)", async () => {
  const h = await openPages();
  const d = h.document;
  const text = h.blocks[0].firstChild;
  await select(h, rangeOf(text, 0, text, 4));
  h.userClick(studioItem(d, "insert-link"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-link-dialog").open, true);
  assert.equal(byId(h, "doc-link-dialog-title").textContent, "하이퍼링크 삽입");
  assert.equal(d.querySelector('#doc-link-dialog label[for="doc-link-address"]').textContent, "웹 주소 및 파일 위치(E)");
  assert.equal(d.querySelector('#doc-link-dialog label[for="doc-link-label"]').textContent, "표시할 텍스트(T)");
  byId(h, "doc-link-address").value = "https://example.org/";
  byId(h, "doc-link-label").value = "예시";
  h.userClick(byId(h, "btn-doc-link-apply"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-link-dialog").open, false);
  const link = h.editor.querySelector("a");
  assert.equal(link?.getAttribute("href"), "https://example.org/");
  await select(h, rangeOf(link.firstChild, 0, link.firstChild, 1));
  h.userClick(studioItem(d, "insert-link"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-link-dialog-title").textContent, "하이퍼링크 편집");
  assert.equal(byId(h, "btn-doc-link-remove").textContent, "링크 제거");
  assert.equal(byId(h, "btn-doc-link-remove").hidden, false);
  byId(h, "doc-link-dialog").close();
  byId(h, "doc-link-dialog").open = false;

  const word = await openWord();
  const wordText = word.blocks[0].firstChild;
  await select(word, rangeOf(wordText, 0, wordText, 4));
  word.userClick(studioItem(word.document, "insert-link"));
  await flushAsyncTurns(8);
  assert.equal(byId(word, "doc-link-dialog-title").textContent, "하이퍼링크 삽입");
  assert.equal(word.document.querySelector('#doc-link-dialog label[for="doc-link-address"]').textContent, "웹 주소 및 파일 위치(E)");
  assert.equal(word.document.querySelector('#doc-link-dialog label[for="doc-link-label"]').textContent, "표시할 텍스트(T)");
  assert.equal(byId(word, "btn-doc-link-remove").textContent, "링크 제거");
});

test("Pages style edit dialog uses reference word-processor labels matching DOC (PD-1097)", async () => {
  const h = await openPages();
  h.userClick(byId(h, "btn-pages-insp-styles-manage"));
  await flushAsyncTurns(8);
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-style-edit-dialog").open, true);
  assert.equal(byId(h, "doc-st-title").textContent, "서식에서 새 스타일 만들기");
  assert.equal(labelFor(h, "doc-st-font"), "글꼴(F)");
  assert.equal(labelFor(h, "doc-st-bold"), "굵게(G)");
  assert.equal(labelFor(h, "doc-st-italic"), "기울임꼴(I)");
  assert.equal(labelFor(h, "doc-st-underline"), "밑줄");
  assert.equal(labelFor(h, "doc-st-color-on"), "글꼴 색(C)");
  assert.equal(labelFor(h, "doc-st-next"), "다음 단락의 스타일(X):");
  assert.equal(labelFor(h, "doc-st-align"), "맞춤(A)");
  assert.equal(h.document.querySelector('#doc-st-align option[value="justify"]').textContent, "양쪽");
  assert.equal(labelFor(h, "doc-st-left"), "왼쪽 들여쓰기");
  assert.equal(labelFor(h, "doc-st-first"), "첫 줄");
  assert.equal(byId(h, "doc-st-color").getAttribute("aria-label"), "글꼴 색");
  assert.equal(h.document.querySelector("#doc-st-color-host [data-color-toggle]").getAttribute("title"), "글꼴 색");
  assert.equal(h.document.querySelector("#doc-st-font option").textContent, "(기본 글꼴)");

  const word = await openWord();
  word.userClick(studioItem(word.document, "format-styles"));
  await flushAsyncTurns(8);
  word.userClick(byId(word, "btn-doc-styles-new"));
  await flushAsyncTurns(8);
  assert.equal(byId(word, "doc-st-title").textContent, "서식에서 새 스타일 만들기");
  assert.equal(labelFor(word, "doc-st-font"), "글꼴(F)");
  assert.equal(labelFor(word, "doc-st-bold"), "굵게(G)");
  assert.equal(labelFor(word, "doc-st-italic"), "기울임꼴(I)");
  assert.equal(labelFor(word, "doc-st-underline"), "밑줄");
  assert.equal(labelFor(word, "doc-st-color-on"), "글꼴 색(C)");
  assert.equal(labelFor(word, "doc-st-next"), "다음 단락의 스타일(X):");
  assert.equal(labelFor(word, "doc-st-align"), "맞춤(A)");
  assert.equal(word.document.querySelector('#doc-st-align option[value="justify"]').textContent, "양쪽");
  assert.equal(labelFor(word, "doc-st-left"), "왼쪽 들여쓰기");
  assert.equal(labelFor(word, "doc-st-first"), "첫 줄");
  assert.equal(byId(word, "doc-st-color").getAttribute("aria-label"), "글꼴 색");
  assert.equal(word.document.querySelector("#doc-st-color-host [data-color-toggle]").getAttribute("title"), "글꼴 색");
  assert.equal(word.document.querySelector("#doc-st-font option").textContent, "(기본 글꼴)");
});

test("Pages format sidebar dialog titles and feedback follow reference word-processor names (PD-1097)", async () => {
  const h = await openPages([p("본문")]);
  const d = h.document;
  assert.equal(d.querySelector('[data-pages-obj-cmd="format-textbox"]').textContent, "도형 서식…");
  assert.equal(d.querySelector('[data-pages-obj-cmd="table-border-bg"]').textContent, "테두리 및 음영…");
  assert.equal(d.querySelector('[data-pages-obj-cmd="table-cell-props"]').textContent, "표 속성…");

  const bodyPara = h.editor.querySelector("p");
  await select(h, rangeOf(bodyPara.firstChild, 0, bodyPara.firstChild, 1));
  h.userClick(byId(h, "btn-pages-insp-para-border"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-para-border-dialog").open, true);
  assert.equal(byId(h, "doc-pb-title").textContent, "테두리 및 음영");
  byId(h, "doc-para-border-dialog").close();
  byId(h, "doc-para-border-dialog").open = false;

  const table = d.createElement("table");
  table.className = "doc-inline-table";
  table.innerHTML = '<tbody><tr><td>셀</td></tr></tbody>';
  h.editor.replaceChildren(table);
  const cell = table.querySelector("td").firstChild;
  await select(h, rangeOf(cell, 0, cell, 1));

  h.userClick(d.querySelector('[data-pages-obj-cmd="table-border-bg"]'));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-cell-border-dialog").open, true);
  assert.equal(byId(h, "doc-cell-border-title").textContent, "테두리 및 음영");
  assert.equal(byId(h, "doc-cb-tab-bg").textContent, "음영");
  assert.equal(d.querySelector("#doc-cell-border-dialog .dialog-tabs").getAttribute("aria-label"), "테두리 및 음영");
  byId(h, "doc-cell-border-dialog").close();
  byId(h, "doc-cell-border-dialog").open = false;

  h.userClick(d.querySelector('[data-pages-obj-cmd="table-cell-props"]'));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-table-props-dialog").open, true);
  assert.equal(byId(h, "doc-table-props-title").textContent, "표 속성");
  byId(h, "doc-table-props-dialog").close();
  byId(h, "doc-table-props-dialog").open = false;

  // Text box format dialog title and feedback use 도형 서식 in both DOC and Pages.
  h.editor.replaceChildren();
  const para = d.createElement("p");
  para.textContent = "본문";
  h.editor.appendChild(para);
  await select(h, rangeOf(para.firstChild, 0, para.firstChild, 0));
  h.userClick(studioItem(d, "insert-textbox"));
  await flushAsyncTurns(8);
  const box = h.editor.querySelector(".eo-textbox");
  assert.ok(box, "text box inserted");
  const inner = box.querySelector("p");
  inner.textContent = "상자 글";
  await select(h, rangeOf(inner.firstChild, 0, inner.firstChild, 0));
  h.userClick(d.querySelector('[data-pages-obj-cmd="format-textbox"]'));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "slide-fmt-dialog").open, true);
  assert.equal(byId(h, "slide-fmt-dialog-title").textContent, "도형 서식");
  h.userClick(byId(h, "btn-slide-fmt-ok"));
  await flushAsyncTurns(8);
  assert.match(byId(h, "status-command-feedback").textContent, /도형 서식 적용 완료/);

  const word = await openWord([p("본문")]);
  const wp = word.editor.querySelector("p");
  await select(word, rangeOf(wp.firstChild, 0, wp.firstChild, 0));
  word.userClick(studioItem(word.document, "insert-textbox"));
  await flushAsyncTurns(8);
  const wbox = word.editor.querySelector(".eo-textbox");
  const winner = wbox.querySelector("p");
  winner.textContent = "상자 글";
  await select(word, rangeOf(winner.firstChild, 0, winner.firstChild, 0));
  word.userClick(studioItem(word.document, "format-textbox"));
  await flushAsyncTurns(8);
  assert.equal(byId(word, "slide-fmt-dialog-title").textContent, "도형 서식");
});
