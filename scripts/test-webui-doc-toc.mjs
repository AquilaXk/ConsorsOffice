import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule, commandItem } from "./test-support/modules.mjs";
import { createRunHarness, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";

// Document table of contents (doc-toc.js): the heading hierarchy, an idempotent update, the links to the
// headings, the limits, the dialog and menu items, and the save payload and reopened file that carry it.

const toc = (h) => h.host.__CONSORSOFFICE_DOC_TOC__;
const byId = (h, id) => h.document.getElementById(id);
const heading = (level, text) => ({ tag: "h" + level, children: [text] });
const navOf = (h) => h.editor.querySelector("nav.eo-doc-toc");
const entries = (h) => Array.from(navOf(h).querySelectorAll("p[data-eo-toc]"));
const shape = (h) => entries(h).map((e) => [Number(e.dataset.eoToc), e.textContent]);

test("entries keep their own heading level, skipped levels stay skipped, blank headings and deeper levels are left out", async () => {
  const h = await createRunHarness([heading(1, "개요"), heading(3, "건너뛴 세부"), heading(2, "배경"), heading(1, "   "), heading(4, "너무 깊음"), p("본문"), heading(1, "결론")]);
  const res = toc(h).applyToc(h.editor, 3);
  assert.equal(res.changed, true);
  assert.equal(res.count, 4);
  assert.deepEqual(shape(h), [[0, "목차"], [1, "개요"], [3, "건너뛴 세부"], [2, "배경"], [1, "결론"]]);
  assert.equal(navOf(h).dataset.tocLevels, "3");
  assert.equal(h.editor.childNodes[0], navOf(h), "without a caret the block opens the document");
  toc(h).applyToc(h.editor, 1);
  assert.deepEqual(shape(h), [[0, "목차"], [1, "개요"], [1, "결론"]]);
  toc(h).applyToc(h.editor, 9);
  assert.equal(navOf(h).dataset.tocLevels, "3", "a level outside 1-3 is the default");
});

test("the block goes before the block the caret is in, and a document without headings is refused", async () => {
  const h = await createRunHarness([p("머리말"), heading(1, "개요"), p("본문")]);
  const caret = h.editor.childNodes[2];
  toc(h).applyToc(h.editor, 3, rangeOf(textNodeOf(caret), 0, textNodeOf(caret), 0));
  assert.equal(h.editor.childNodes[2], navOf(h));
  const none = await createRunHarness([p("본문만")]);
  assert.deepEqual(toc(none).applyToc(none.editor, 3), { changed: false, error: "제목 없음" });
  assert.equal(navOf(none), null);
});

test("updating rebuilds the block in place: a second pass changes nothing, a new heading appears, and the title text stays", async () => {
  const h = await createRunHarness([heading(1, "개요"), heading(2, "배경")]);
  toc(h).applyToc(h.editor, 2);
  navOf(h).querySelector('p[data-eo-toc="0"]').textContent = "차례";
  const snapshot = () => JSON.stringify([shape(h), entries(h).map((e) => e.querySelector("a")?.getAttribute("href")), navOf(h).dataset.tocLevels]);
  const first = toc(h).updateToc(h.editor);
  const once = snapshot();
  toc(h).updateToc(h.editor);
  assert.equal(snapshot(), once, "idempotent");
  assert.equal(first.count, 2);
  assert.equal(h.editor.querySelectorAll("nav.eo-doc-toc").length, 1, "no second block");
  assert.equal(shape(h)[0][1], "차례");
  h.editor.appendChild(Object.assign(h.document.createElement("h2"), { textContent: "추가" }));
  toc(h).updateToc(h.editor);
  assert.deepEqual(shape(h).map(([, t]) => t), ["차례", "개요", "배경", "추가"]);
  const none = await createRunHarness([heading(1, "개요")]);
  assert.deepEqual(toc(none).updateToc(none.editor), { changed: false, error: "목차 없음" });
});

test("an entry is a link to its heading; the entry of a reopened file finds the same heading by level and text", async () => {
  const h = await createRunHarness([heading(1, "개요"), heading(2, "배경"), heading(2, "배경"), heading(1, "결론")]);
  toc(h).applyToc(h.editor, 3);
  const [, , second, third] = entries(h);
  const link = second.querySelector("a");
  const target = h.editor.querySelectorAll("h2")[0];
  assert.equal(link.getAttribute("href"), "#" + target.id);
  assert.equal(toc(h).headingFor(h.editor, second), target);
  assert.equal(toc(h).headingFor(h.editor, third), h.editor.querySelectorAll("h2")[1]);
  // The same entries without their ids, as a file gives them.
  h.editor.querySelectorAll("h1, h2").forEach((el) => el.removeAttribute("id"));
  entries(h).forEach((e) => e.querySelector("a")?.setAttribute("href", "#"));
  assert.equal(toc(h).headingFor(h.editor, second), target);
  assert.equal(toc(h).headingFor(h.editor, third), h.editor.querySelectorAll("h2")[1]);
});

test("clicking an entry scrolls to its heading and puts the caret there; the title does not move anything", async () => {
  const h = await createRunHarness([heading(1, "개요"), heading(1, "결론")]);
  toc(h).applyToc(h.editor, 3);
  const scrolled = [];
  h.editor.querySelectorAll("h1").forEach((el) => {
    el.scrollIntoView = () => scrolled.push(el.textContent);
  });
  const link = entries(h)[2].querySelector("a");
  link.dispatchEvent({ type: "click", target: link }); // the harness stubs a created anchor's click() as a download
  assert.deepEqual(scrolled, ["결론"]);
  assert.equal(h.selection.getRangeAt(0).startContainer, h.editor.querySelectorAll("h1")[1]);
  h.userClick(entries(h)[0]);
  assert.deepEqual(scrolled, ["결론"]);
});

test("a document over the heading or title limit keeps what it had", async () => {
  const { MAX_HEADINGS, MAX_TITLE_CHARS } = toc(await createRunHarness([]));
  const many = await createRunHarness(Array.from({ length: MAX_HEADINGS + 1 }, (_, i) => heading(1, "제목 " + i)));
  assert.deepEqual(toc(many).applyToc(many.editor, 3), { changed: false, error: "제목 수 초과" });
  assert.equal(navOf(many), null);
  const exact = await createRunHarness(Array.from({ length: MAX_HEADINGS }, (_, i) => heading(1, "제목 " + i)));
  assert.equal(toc(exact).applyToc(exact.editor, 3).count, MAX_HEADINGS);
  const long = await createRunHarness([heading(1, "가".repeat(MAX_TITLE_CHARS + 1))]);
  assert.deepEqual(toc(long).applyToc(long.editor, 3), { changed: false, error: "제목 길이 초과" });
  const edge = await createRunHarness([heading(1, "가".repeat(MAX_TITLE_CHARS))]);
  assert.equal(toc(edge).applyToc(edge.editor, 3).changed, true);
  edge.editor.appendChild(Object.assign(edge.document.createElement("h1"), { textContent: "가".repeat(MAX_TITLE_CHARS + 1) }));
  const before = shape(edge);
  assert.equal(toc(edge).updateToc(edge.editor).error, "제목 길이 초과");
  assert.deepEqual(shape(edge), before, "a refused update leaves the block as it was");
});

test("the menu item asks for the levels, 확인 makes the block, the update item rebuilds it", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "DOC");
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  editor.replaceChildren();
  for (const [level, text] of [[1, "개요"], [2, "배경"], [3, "세부"]]) editor.appendChild(Object.assign(h.document.createElement("h" + level), { textContent: text }));
  h.userClick(commandItem(h.document, "doc-mod-toc"));
  await flushAsyncTurns(10);
  const dialog = byId(h, "doc-toc-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-toc-levels").value, "3");
  assert.equal(byId(h, "doc-toc-levels").getAttribute("min"), "1");
  assert.equal(byId(h, "doc-toc-levels").getAttribute("max"), "6");
  byId(h, "doc-toc-levels").value = "2";
  byId(h, "btn-doc-toc-apply").click();
  await flushAsyncTurns(10);
  assert.equal(dialog.open, false);
  assert.equal(editor.querySelectorAll("nav.eo-doc-toc p[data-eo-toc]").length, 3, "the title and two entries");
  editor.appendChild(Object.assign(h.document.createElement("h2"), { textContent: "추가" }));
  h.userClick(commandItem(h.document, "doc-mod-toc-update"));
  await flushAsyncTurns(10);
  const updateDialog = byId(h, "doc-toc-update-dialog");
  assert.equal(updateDialog.open, true);
  assert.equal(byId(h, "doc-toc-update-all").checked, true);
  assert.deepEqual(Array.from(updateDialog.querySelectorAll('input[name="doc-toc-update-mode"]'), (el) => el.closest("label").textContent.trim()), [
    "페이지 번호만 업데이트",
    "목차 전체 업데이트",
  ]);
  byId(h, "btn-doc-toc-update-ok").click();
  await flushAsyncTurns(10);
  assert.equal(updateDialog.open, false);
  assert.equal(editor.querySelectorAll("nav.eo-doc-toc").length, 1);
  assert.equal(editor.querySelectorAll("nav.eo-doc-toc p[data-eo-toc]").length, 4);
  assert.equal(byId(h, "status-command-feedback").textContent, "목차 3항목");
});

test("the dialog shows its levels and one button row, and has no explanatory sentence", async () => {
  const h = await createWorkspaceHarness();
  const dialog = byId(h, "doc-toc-dialog");
  assert.equal(dialog.className, "tool-dialog");
  assert.equal(dialog.querySelector(".dialog-title span").textContent, "목차");
  assert.equal(dialog.querySelector('label[for="doc-toc-levels"]').textContent, "수준 표시(L):");
  assert.equal(dialog.querySelector('label[for="doc-toc-fill"]').textContent, "탭 채움선(B):");
  assert.equal(dialog.querySelector('label[for="doc-toc-format"]').textContent, "서식(T):");
  assert.deepEqual(Array.from(dialog.querySelectorAll(".dialog-footer button"), (b) => b.textContent), ["취소", "확인"]);
  assert.ok(dialog.querySelector("#btn-doc-toc-apply").className.includes("dialog-btn-primary"));
  const tocPane = dialog.querySelector('[data-toc-pane="toc"]');
  const texts = [...dialog.querySelectorAll(".dialog-title span, .dialog-footer button"), ...tocPane.querySelectorAll(".dialog-label, option")].map((el) => el.textContent.trim());
  assert.ok(texts.every((t) => t.length <= 16 && !/[.。]$/.test(t)), texts.join("|"));
});

test("the save payload gives the block its roles, the headings their bookmarks and the entries links to them; a file with them opens as a block again that still goes to the headings", async () => {
  const h = await createRunHarness([heading(1, "개요"), heading(2, "배경"), p("본문")]);
  toc(h).applyToc(h.editor, 3);
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.deepEqual(blocks.map((b) => [b.runs.map((r) => r.text).join(""), b.toc, b.heading, b.bookmark, b.runs[0].link]), [
    ["목차", 0, undefined, undefined, undefined], ["개요", 1, undefined, undefined, "#_Toc1"], ["배경", 2, undefined, undefined, "#_Toc2"],
    ["개요", undefined, 1, 1, undefined], ["배경", undefined, 2, 2, undefined], ["본문", undefined, undefined, undefined, undefined],
  ]);

  const opened = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  await pickFile(opened.document, makeFixtureFile("목차.docx", { blocks }));
  const editor = byId(opened, "doc-editor");
  const nav = editor.querySelector("nav.eo-doc-toc");
  assert.ok(nav);
  assert.equal(nav.getAttribute("contenteditable"), "false");
  assert.deepEqual(Array.from(nav.querySelectorAll("p[data-eo-toc]"), (e) => [Number(e.dataset.eoToc), e.textContent]), [[0, "목차"], [1, "개요"], [2, "배경"]]);
  assert.deepEqual(Array.from(nav.querySelectorAll("a"), (a) => a.getAttribute("href")), ["#eo-h-1", "#eo-h-2"]);
  assert.deepEqual(Array.from(editor.querySelectorAll("h1, h2"), (el) => el.id), ["eo-h-1", "eo-h-2"]);
  assert.equal(editor.querySelectorAll("nav.eo-doc-toc").length, 1);
  const api = opened.host.__CONSORSOFFICE_DOC_TOC__;
  const entry = nav.querySelectorAll("p[data-eo-toc]")[2];
  assert.equal(api.headingFor(editor, entry), editor.querySelector("h2"), "the entry goes to the heading by its bookmark");
  const again = opened.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  assert.deepEqual(again, blocks, "saving the opened file gives the same blocks");
  const res = api.updateToc(editor);
  assert.equal(res.changed, true);
  assert.equal(editor.querySelectorAll("nav.eo-doc-toc").length, 1, "update replaces the block that was opened");
  assert.equal(res.toc.dataset.tocLevels, "2", "a file keeps no setting: the deepest entry gives the levels");
});

test("a bookmark number past the engine's range, a foreign link and a heading without a bookmark are not sent", async () => {
  const h = await createRunHarness([heading(1, "개요")]);
  toc(h).applyToc(h.editor, 3);
  const head = h.editor.querySelector("h1");
  head.setAttribute("id", "eo-h-4294967296");
  const entry = navOf(h).querySelectorAll("p")[1];
  entry.querySelector("a").setAttribute("href", "#eo-h-4294967296");
  let blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.equal(blocks[1].runs[0].link, undefined);
  assert.equal(blocks[2].bookmark, undefined);
  head.setAttribute("id", "eo-h-0");
  entry.querySelector("a").setAttribute("href", "https://example.com/");
  blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.equal(blocks[1].runs[0].link, undefined, "an entry only links to a bookmark");
  assert.equal(blocks[2].bookmark, undefined);
  head.setAttribute("id", "eo-h-4294967295");
  assert.equal(h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor)[2].bookmark, 4294967295);
});

// A page layout that puts four lines on a page: a block is one line, the table of contents is one line per entry.
// It counts its passes so a test can see the numbers were measured again after the block was in place.
function fakePages(h, { active = true, linesPerPage = 4 } = {}) {
  const api = {
    passes: 0,
    isActive: () => active,
    layoutNow() {
      api.passes += 1;
    },
    pageCount: () => (active ? 99 : 0),
    headingPages() {
      let line = 0;
      const out = [];
      for (const el of h.editor.childNodes) {
        if (el.tagName === "NAV") line += el.querySelectorAll("p").length;
        else {
          if (/^H[1-6]$/.test(el.tagName)) out.push({ el, level: Number(el.tagName[1]), page: Math.floor(line / linesPerPage) + 1 });
          line += 1;
        }
      }
      return out;
    },
  };
  h.host.__CONSORSOFFICE_DOC_PAGES__ = api;
  return api;
}
const pageNumbers = (h) => entries(h).slice(1).map((e) => e.dataset.eoTocPage);
const sixHeadings = () => [heading(1, "가"), p("a"), heading(2, "나"), p("b"), heading(1, "다"), p("c"), heading(3, "라"), p("d")];

test("with page numbers each entry shows the page its heading is on once the block is in place, measured until the numbers settle", async () => {
  const h = await createRunHarness(sixHeadings());
  const api = fakePages(h);
  toc(h).applyToc(h.editor, 3, null, { pages: true, dots: true });
  // The block (title + 4 entries) opens the document, so every heading is 5 lines further down than without it.
  const expected = api.headingPages().map((x) => String(x.page));
  assert.deepEqual(pageNumbers(h), expected);
  assert.deepEqual(expected, ["2", "2", "3", "3"]);
  assert.ok(api.passes >= 2, "measured before and after the block went in");
  assert.ok(entries(h).slice(1).every((e) => e.dataset.eoTocDots === "true"));
  assert.equal(navOf(h).dataset.tocPages, "true");
  assert.equal(entries(h)[0].dataset.eoTocPage, undefined, "the title has no number");
});

test("a block without page numbers, without a layout or with the layout off has none, and no error", async () => {
  const off = await createRunHarness(sixHeadings());
  fakePages(off);
  assert.equal(toc(off).applyToc(off.editor, 3, null, { pages: false }).changed, true);
  assert.deepEqual(pageNumbers(off), [undefined, undefined, undefined, undefined]);
  const none = await createRunHarness(sixHeadings());
  delete none.host.__CONSORSOFFICE_DOC_PAGES__;
  assert.equal(toc(none).applyToc(none.editor, 3, null, { pages: true }).changed, true);
  assert.deepEqual(pageNumbers(none), [undefined, undefined, undefined, undefined]);
  const inactive = await createRunHarness(sixHeadings());
  fakePages(inactive, { active: false });
  assert.equal(toc(inactive).applyToc(inactive.editor, 3, null, { pages: true }).changed, true);
  assert.deepEqual(pageNumbers(inactive), [undefined, undefined, undefined, undefined]);
});

test("updating measures the pages again with the block's own settings, and a stable layout changes nothing", async () => {
  const h = await createRunHarness(sixHeadings());
  fakePages(h);
  toc(h).applyToc(h.editor, 3, null, { pages: true, dots: false });
  const before = pageNumbers(h);
  toc(h).updateToc(h.editor);
  assert.deepEqual(pageNumbers(h), before, "idempotent");
  assert.ok(entries(h).slice(1).every((e) => e.dataset.eoTocDots === "false"), "the fill stays blank");
  for (let i = 0; i < 4; i += 1) h.editor.insertBefore(Object.assign(h.document.createElement("p"), { textContent: "더" }), h.editor.childNodes[1]);
  toc(h).updateToc(h.editor);
  assert.notDeepEqual(pageNumbers(h), before, "the pages moved");
  assert.deepEqual(pageNumbers(h), fakePages(h) && h.host.__CONSORSOFFICE_DOC_PAGES__.headingPages().map((x) => String(x.page)));
});

test("the dialog has 페이지 번호 표시 (on) and 탭 채움선 (점선, off while the numbers or right-align are off) and passes them to the command", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "DOC");
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  editor.replaceChildren();
  for (const [level, text] of [[1, "개요"], [2, "배경"]]) editor.appendChild(Object.assign(h.document.createElement("h" + level), { textContent: text }));
  const api = fakePages({ editor, host: h.host });
  h.userClick(commandItem(h.document, "doc-mod-toc"));
  await flushAsyncTurns(10);
  const dialog = byId(h, "doc-toc-dialog");
  assert.equal(byId(h, "doc-toc-pages").checked, true);
  assert.equal(byId(h, "doc-toc-right").checked, true);
  assert.equal(byId(h, "doc-toc-hyperlinks").checked, true);
  assert.equal(byId(h, "doc-toc-fill").value, "dot");
  assert.deepEqual(Array.from(byId(h, "doc-toc-fill").querySelectorAll("option"), (o) => o.textContent), ["(없음)", "점선", "파선", "실선"]);
  assert.deepEqual(Array.from(dialog.querySelector('[data-toc-pane="toc"]').querySelectorAll(".dialog-label, .dialog-checkbox"), (el) => el.textContent.trim()), [
    "인쇄 미리 보기(V)",
    "페이지 번호 표시(S)",
    "페이지 번호를 오른쪽에 맞춤(R)",
    "탭 채움선(B):",
    "웹 미리 보기(W)",
    "페이지 번호 대신 하이퍼링크 사용(H)",
    "서식(T):",
    "수준 표시(L):",
  ]);
  byId(h, "doc-toc-pages").checked = false;
  byId(h, "doc-toc-pages").dispatchEvent({ type: "change", target: byId(h, "doc-toc-pages") });
  assert.equal(byId(h, "doc-toc-right").disabled, true);
  assert.equal(byId(h, "doc-toc-fill").disabled, true);
  byId(h, "doc-toc-pages").checked = true;
  byId(h, "doc-toc-pages").dispatchEvent({ type: "change", target: byId(h, "doc-toc-pages") });
  assert.equal(byId(h, "doc-toc-right").disabled, false);
  assert.equal(byId(h, "doc-toc-fill").disabled, false);
  byId(h, "doc-toc-fill").value = "none";
  byId(h, "btn-doc-toc-apply").click();
  await flushAsyncTurns(10);
  assert.ok(api.passes >= 1);
  const nav = editor.querySelector("nav.eo-doc-toc");
  assert.deepEqual(Array.from(nav.querySelectorAll("p[data-eo-toc-page]"), (e) => e.dataset.eoTocDots), ["false", "false"]);
  // Open again: the dialog shows what the block has.
  h.userClick(commandItem(h.document, "doc-mod-toc"));
  await flushAsyncTurns(10);
  assert.equal(byId(h, "doc-toc-pages").checked, true);
  assert.equal(byId(h, "doc-toc-fill").value, "none");
});

test("the save payload carries each entry's page and fill, and a file with them opens with the numbers and keeps them on update", async () => {
  const h = await createRunHarness(sixHeadings());
  fakePages(h);
  toc(h).applyToc(h.editor, 2, null, { pages: true, dots: true });
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  const entryBlocks = blocks.filter((b) => b.toc > 0);
  assert.deepEqual(entryBlocks.map((b) => [b.runs[0].text, b.tocPage, b.tocDots]), [["가", 2, true], ["나", 2, true], ["다", 3, true]]);
  assert.equal(blocks[0].tocPage, undefined, "the title has no page");
  assert.equal(blocks.at(-1).tocPage, undefined);

  const opened = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  await pickFile(opened.document, makeFixtureFile("목차.docx", { blocks }));
  const editor = byId(opened, "doc-editor");
  const shown = Array.from(editor.querySelectorAll("nav.eo-doc-toc p[data-eo-toc-page]"), (e) => [e.textContent, e.dataset.eoTocPage, e.dataset.eoTocDots]);
  assert.deepEqual(shown, [["가", "2", "true"], ["나", "2", "true"], ["다", "3", "true"]]);
  assert.deepEqual(opened.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor), blocks);
  fakePages({ editor, host: opened.host });
  const res = opened.host.__CONSORSOFFICE_DOC_TOC__.updateToc(editor);
  assert.equal(res.toc.dataset.tocPages, "true", "a file keeps no setting: the numbers it shows decide");
  assert.ok(Array.from(res.toc.querySelectorAll("p[data-eo-toc-page]")).length >= 3);
});


test("damaged level values and headings outside the body are refused cleanly", async () => {
  const h = await createRunHarness([heading(1, "개요"), heading(2, "배경"), heading(3, "세부")]);
  const allowed = toc(h).collectHeadings(h.editor, 3, "document", null, [true, [2], "3"]).headings;
  assert.deepEqual(allowed.map((x) => [x.level, x.text]), [[3, "세부"]], "only a real level 3 is kept");
  toc(h).applyToc(h.editor, [2]);
  assert.equal(navOf(h).dataset.tocLevels, "3", "an array is not a level");
  toc(h).applyToc(h.editor, true);
  assert.equal(navOf(h).dataset.tocLevels, "3", "a boolean is not a level 1");
  toc(h).applyToc(h.editor, "2");
  assert.equal(navOf(h).dataset.tocLevels, "2", "a numeric string from the dialog is a level");
  const notes = h.document.createElement("section");
  notes.dataset.eoNotes = "footnote";
  notes.appendChild(Object.assign(h.document.createElement("h1"), { textContent: "각주 제목" }));
  const hf = h.document.createElement("header");
  hf.dataset.eoHf = "header";
  hf.appendChild(Object.assign(h.document.createElement("h2"), { textContent: "머리말 제목" }));
  h.editor.appendChild(notes);
  h.editor.appendChild(hf);
  const listed = toc(h).collectHeadings(h.editor, 3).headings.map((x) => x.text);
  assert.deepEqual(listed, ["개요", "배경", "세부"], "notes and header/footer headings are not in the body TOC");
});

test("page-number-only update leaves a block made without page numbers without them", async () => {
  const h = await createRunHarness(sixHeadings());
  fakePages(h);
  toc(h).applyToc(h.editor, 3, null, { pages: false });
  const res = toc(h).refreshTocPages(h.editor);
  assert.equal(res.changed, false);
  assert.deepEqual(pageNumbers(h), [undefined, undefined, undefined, undefined]);
  assert.equal(toc(h).applyToc(null, 3).error, "삽입 위치 없음");
});

test("damaged toc roles and pages in the editor are not sent as invalid payload values", async () => {
  const h = await createRunHarness([heading(1, "개요")]);
  toc(h).applyToc(h.editor, 3);
  const doc = h.document;
  const bad = doc.createElement("p");
  bad.dataset.eoToc = "11";
  bad.dataset.eoTocPage = "3";
  bad.textContent = "손상";
  navOf(h).appendChild(bad);
  const zero = doc.createElement("p");
  zero.dataset.eoToc = "01";
  zero.dataset.eoTocPage = "2";
  zero.textContent = "손상2";
  navOf(h).appendChild(zero);
  const title = navOf(h).querySelector('p[data-eo-toc="0"]');
  title.dataset.eoTocPage = "2";
  const entry = navOf(h).querySelector('p[data-eo-toc="1"]');
  entry.dataset.eoTocPage = "0x10";
  const indexNav = doc.createElement("nav");
  indexNav.className = "eo-doc-toc";
  indexNav.dataset.eoTocSource = "index:2:1";
  const letter = doc.createElement("p");
  letter.dataset.eoToc = "10";
  letter.dataset.eoTocPage = "3";
  letter.textContent = "ㄱ";
  indexNav.appendChild(letter);
  h.editor.appendChild(indexNav);
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  const plain = blocks.filter((b) => b.runs?.[0]?.text === "손상" || b.runs?.[0]?.text === "손상2");
  assert.deepEqual(plain.map((b) => [b.toc, b.tocPage]), [[undefined, undefined], [undefined, undefined]]);
  assert.equal(blocks.find((b) => b.runs?.[0]?.text === "목차").tocPage, undefined);
  assert.equal(blocks.find((b) => b.runs?.[0]?.text === "개요" && b.toc === 1).tocPage, undefined);
  const groupBlock = blocks.find((b) => b.toc === 10);
  assert.equal(groupBlock.tocPage, undefined, "an index letter line never carries a page number");
  assert.deepEqual(groupBlock.tocSource, { kind: "index", columns: 2, rightAlign: true });
});

const clickIn = async (h, el) => {
  h.userClick(el);
  await flushAsyncTurns(8);
};
const openTocDialog = async (h) => {
  h.userClick(commandItem(h.document, "doc-mod-toc"));
  await flushAsyncTurns(10);
  return byId(h, "doc-toc-dialog");
};

test("the toc dialog has the four tabs, the options subdialog filters levels and cancelling discards drafts", async () => {
  const h = await createRunHarness([heading(1, "개요"), heading(2, "배경"), heading(3, "세부")]);
  const dialog = await openTocDialog(h);
  assert.deepEqual(Array.from(dialog.querySelectorAll("[data-toc-tab]"), (el) => el.textContent.trim()), ["색인(X)", "목차(C)", "그림 목차(F)", "관련 근거 목차(A)"]);
  assert.equal(dialog.querySelectorAll("[data-toc-pane]").length, 4);
  assert.equal(dialog.querySelector('[data-toc-pane="toc"]').hidden, false);
  assert.equal(byId(h, "btn-doc-toc-options").textContent, "옵션(O)…");
  assert.equal(byId(h, "btn-doc-toc-modify").textContent, "수정(M)…");
  await clickIn(h, byId(h, "btn-doc-toc-options"));
  assert.equal(byId(h, "doc-toc-options-dialog").open, true);
  assert.equal(byId(h, "doc-toc-options-title").textContent, "목차 옵션");
  assert.equal(byId(h, "doc-toc-options-dialog").querySelector(".doc-toc-opt-method").textContent, "목차 만드는 방법:");
  assert.equal(byId(h, "doc-toc-options-dialog").querySelector('label[for="doc-toc-opt-styles-enabled"], .doc-toc-opt-check')?.textContent.trim(), "스타일(S)");
  assert.equal(byId(h, "btn-doc-toc-options-reset").textContent, "원래대로(R)");
  const rows = () => Array.from(byId(h, "doc-toc-options-styles").querySelectorAll(".doc-toc-opt-row"));
  assert.ok(rows().length >= 6);
  const row2 = () => rows().find((r) => r.dataset.styleName === "제목 2");
  const cb2 = row2().querySelector(".doc-toc-opt-style-check");
  cb2.checked = false;
  cb2.dispatchEvent({ type: "change", target: cb2, bubbles: true });
  await clickIn(h, byId(h, "btn-doc-toc-options-ok"));
  assert.equal(byId(h, "doc-toc-options-dialog").open, false);
  assert.deepEqual(Array.from(byId(h, "doc-toc-print-preview").children, (r) => r.dataset.level), ["1", "3"]);
  await clickIn(h, byId(h, "btn-doc-toc-options"));
  assert.equal(row2().querySelector(".doc-toc-opt-style-check").checked, false, "the options subdialog keeps its draft until confirmed");
  await clickIn(h, byId(h, "btn-doc-toc-options-reset"));
  await clickIn(h, byId(h, "btn-doc-toc-options-ok"));
  assert.deepEqual(Array.from(byId(h, "doc-toc-print-preview").children, (r) => r.dataset.level), ["1", "2", "3"], "원래대로 restores the defaults");
  await clickIn(h, byId(h, "btn-doc-toc-options"));
  const again = row2().querySelector(".doc-toc-opt-style-check");
  again.checked = false;
  again.dispatchEvent({ type: "change", target: again, bubbles: true });
  await clickIn(h, byId(h, "doc-toc-options-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  assert.equal(byId(h, "doc-toc-options-dialog").open, false);
  await clickIn(h, dialog.querySelector(".dialog-footer [data-dialog-close]"));
  assert.equal(dialog.open, false);
  await openTocDialog(h);
  await clickIn(h, byId(h, "btn-doc-toc-options"));
  assert.equal(row2().querySelector(".doc-toc-opt-style-check").checked, true, "closing the toc dialog discards the unconfirmed options draft");
  await clickIn(h, byId(h, "doc-toc-options-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  await clickIn(h, dialog.querySelector(".dialog-footer [data-dialog-close]"));
});

test("the style subdialog edits the toc style, applies it to entries and persists it in the document meta", async () => {
  const h = await createRunHarness([heading(1, "개요"), heading(2, "배경"), heading(3, "세부")]);
  const dialog = await openTocDialog(h);
  await clickIn(h, byId(h, "btn-doc-toc-modify"));
  assert.equal(byId(h, "doc-toc-style-dialog").open, true);
  assert.equal(byId(h, "doc-toc-style-title").textContent, "스타일");
  assert.deepEqual(Array.from(byId(h, "doc-toc-style-list").children, (li) => li.textContent), Array.from({ length: 9 }, (_, i) => "목차 " + (i + 1)));
  await clickIn(h, byId(h, "btn-doc-toc-style-modify"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, true);
  assert.equal(byId(h, "doc-st-title").textContent, "스타일 수정");
  assert.equal(byId(h, "doc-st-name").value, "목차 1");
  assert.equal(byId(h, "doc-st-name").readOnly, true);
  byId(h, "doc-st-bold").checked = true;
  byId(h, "doc-st-size").value = "14";
  await clickIn(h, byId(h, "btn-doc-st-ok"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, false);
  assert.ok(byId(h, "doc-toc-style-desc").textContent.includes("14포인트"));
  assert.ok(byId(h, "doc-toc-style-desc").textContent.includes("굵게"));
  await clickIn(h, byId(h, "btn-doc-toc-style-ok"));
  assert.equal(byId(h, "doc-toc-style-dialog").open, false);
  assert.equal(dialog.open, true);
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  assert.equal(dialog.open, false);
  const made = entries(h).slice(1);
  assert.deepEqual(made.map((e) => [e.dataset.eoToc, e.dataset.eoStyle, e.style.fontSize, e.style.fontWeight]), [
    ["1", "목차 1", "14pt", "700"],
    ["2", "목차 2", "10pt", ""],
    ["3", "목차 3", "10pt", ""],
  ]);
  const styles = JSON.parse(h.editor.dataset.eoWordMeta).styles;
  assert.equal(styles.find((s) => s.name === "목차 1").sizeHalfPt, 28);
  assert.equal(styles.find((s) => s.name === "목차 1").bold, true);
  assert.ok(Array.isArray(styles));
  await openTocDialog(h);
  await clickIn(h, byId(h, "btn-doc-toc-modify"));
  assert.ok(byId(h, "doc-toc-style-desc").textContent.includes("14포인트"), "the saved toc style is read back from the document");
  await clickIn(h, byId(h, "btn-doc-toc-style-modify"));
  byId(h, "doc-st-size").value = "18";
  await clickIn(h, byId(h, "doc-style-edit-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  assert.ok(byId(h, "doc-toc-style-desc").textContent.includes("14포인트"), "cancelling the style form keeps the previous style");
  await clickIn(h, byId(h, "doc-toc-style-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  await clickIn(h, dialog.querySelector(".dialog-footer [data-dialog-close]"));
});

test("the options dialog adds TC entry fields and the index, figures and authorities tabs apply with their styles", async () => {
  const h = await createRunHarness([p("사과와 배"), p("끝")]);
  const doc = h.document;
  const field = (code, parent, text = "") => {
    const span = doc.createElement("span");
    span.className = "eo-field-code";
    span.setAttribute("contenteditable", "false");
    span.dataset.eoFieldCode = code;
    span.textContent = text;
    if (parent) parent.appendChild(span);
    return span;
  };
  field('XE "사과"', h.blocks[0]);
  field('XE "사과:빨강"', h.blocks[0]);
  const cap = doc.createElement("p");
  cap.dataset.eoCaption = "true";
  cap.appendChild(doc.createTextNode("그림 "));
  cap.appendChild(field("SEQ 그림 \\* ARABIC", null, "1"));
  cap.appendChild(doc.createTextNode(". 처음"));
  h.editor.appendChild(cap);
  field('TA "Baldwin v. Alberti" \\c "cases"', h.blocks[1]);
  const tc = field('TC "별도 항목" \\l 1', h.blocks[1]);
  const savedMarks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.ok(savedMarks.some((b) => b.runs?.some((r) => r.fieldCode === 'TA "Baldwin v. Alberti" \\c "cases"' && r.text === "")), "a TA mark keeps its raw category instruction");
  assert.ok(savedMarks.some((b) => b.runs?.some((r) => r.fieldCode === 'TC "별도 항목" \\l 1' && r.text === "")), "a TC mark keeps its instruction");
  assert.ok(tc);

  let dialog = await openTocDialog(h);
  await clickIn(h, byId(h, "btn-doc-toc-options"));
  byId(h, "doc-toc-opt-fields").checked = true;
  await clickIn(h, byId(h, "btn-doc-toc-options-ok"));
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  const withFields = entries(h).find((e) => e.textContent === "별도 항목");
  assert.ok(withFields, "the 목차 항목 필드 option lists TC fields");
  assert.equal(withFields.dataset.eoToc, "1");
  assert.equal(navOf(h).dataset.tocFields, "true");

  dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="index"]'));
  assert.equal(dialog.querySelector('[data-toc-pane="index"]').hidden, false);
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  const indexNav = h.editor.querySelector('nav[data-eo-toc-source^="index:"]');
  assert.equal(indexNav.querySelector('p[data-eo-toc="1"]').dataset.eoStyle, "색인 1");
  assert.equal(indexNav.querySelector('p[data-eo-toc="2"]').dataset.eoStyle, "색인 2");
  assert.equal(indexNav.querySelector('p[data-eo-toc="10"]').dataset.eoStyle, undefined, "a letter line keeps no entry style");
  assert.ok(h.editor.dataset.eoWordMeta.includes("색인 1"));

  dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="figures"]'));
  assert.equal(dialog.querySelector('label[for="doc-toc-figures-format"]').textContent, "서식(T):");
  assert.equal(byId(h, "doc-toc-figures-include-label").closest("label").textContent.trim(), "레이블/번호 포함(N)");
  assert.deepEqual(Array.from(byId(h, "doc-toc-figures-format").querySelectorAll("option"), (o) => o.textContent), ["사용자 지정 스타일", "기본형", "장식형", "가운데", "공식", "단순"]);
  const figPane = dialog.querySelector('[data-toc-pane="figures"]');
  const figRows = Array.from(figPane.children);
  const labelRow = byId(h, "doc-toc-figures-include-label").closest(".dialog-row");
  assert.ok(figRows.indexOf(figPane.querySelector(".doc-toc-section")) < figRows.indexOf(labelRow), "the label checkbox sits in the general section");
  assert.ok(figRows[figRows.indexOf(labelRow) - 1].textContent.includes("캡션 레이블(L):"), "the label checkbox follows the caption label row");
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  const figNav = h.editor.querySelector('nav[data-eo-toc-source="captions:그림"]');
  assert.equal(figNav.querySelector("p[data-eo-toc]").dataset.eoStyle, "목차 1");

  dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="authorities"]'));
  assert.equal(byId(h, "doc-toc-auth-keep").closest("label").textContent.trim(), "원래 설정된 서식을 유지(B)");
  assert.equal(dialog.querySelector('label[for="doc-toc-auth-format"]').textContent, "서식(T):");
  assert.deepEqual(Array.from(byId(h, "doc-toc-auth-categories").children, (li) => li.textContent), ["모두", "판례", "법령", "기타 권한", "규칙", "규약", "법규", "조항"]);
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  const authNav = h.editor.querySelector('nav[data-eo-toc-source="authorities"]');
  assert.equal(authNav.textContent, "Baldwin v. Alberti");
  assert.equal(authNav.querySelector("p[data-eo-toc]").dataset.eoStyle, "목차 1");
  assert.equal(authNav.dataset.tocAuthCategory, "all");
});

test("the figure options subdialog checks style and TC entry fields independently and keeps its draft until confirmed", async () => {
  const h = await createRunHarness([p("본문")]);
  const doc = h.document;
  const field = (code, text = "") => {
    const span = doc.createElement("span");
    span.className = "eo-field-code";
    span.setAttribute("contenteditable", "false");
    span.dataset.eoFieldCode = code;
    span.textContent = text;
    h.blocks[0].appendChild(span);
    return span;
  };
  const cap = doc.createElement("p");
  cap.dataset.eoCaption = "true";
  cap.appendChild(doc.createTextNode("그림 "));
  cap.appendChild(field("SEQ 그림 \\* ARABIC", "1"));
  cap.appendChild(doc.createTextNode(". 처음"));
  h.editor.appendChild(cap);
  field('TC "표 항목" \\f "표" \\l 1');
  field('TC "그림 항목" \\f "그림" \\l 1');

  const dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="figures"]'));
  assert.equal(byId(h, "doc-toc-dialog-title").textContent, "그림 목차");
  await clickIn(h, byId(h, "btn-doc-toc-fig-options"));
  const figDialog = byId(h, "doc-toc-fig-options-dialog");
  assert.equal(figDialog.open, true);
  assert.equal(byId(h, "doc-toc-fig-options-title").textContent, "그림 목차 옵션");
  assert.equal(figDialog.querySelector(".doc-toc-fig-opt-method").textContent, "그림 목차 만드는 방법:");
  assert.equal(byId(h, "doc-toc-fig-opt-style-on").closest("label").textContent.trim(), "스타일(S):");
  assert.equal(byId(h, "doc-toc-fig-opt-fields-on").closest("label").textContent.trim(), "그림 목차 항목 필드(E)");
  assert.equal(figDialog.querySelector('label[for="doc-toc-fig-opt-identifier"]').textContent, "목차 식별자(T):");
  assert.equal(byId(h, "doc-toc-fig-opt-style-on").getAttribute("type"), "checkbox");
  assert.equal(byId(h, "doc-toc-fig-opt-fields-on").getAttribute("type"), "checkbox");
  assert.equal(byId(h, "doc-toc-fig-opt-identifier").tagName, "SELECT");
  assert.deepEqual(Array.from(byId(h, "doc-toc-fig-opt-identifier").querySelectorAll("option"), (o) => o.value), ["A", "B", "C", "D", "E", "F", "표", "그림"]);
  assert.equal(byId(h, "doc-toc-fig-opt-style-on").checked, true);
  assert.equal(byId(h, "doc-toc-fig-opt-fields-on").checked, false);
  assert.equal(byId(h, "doc-toc-fig-opt-identifier").disabled, true, "the identifier is off while the TC entry field box is unchecked");
  const styleOff = byId(h, "doc-toc-fig-opt-style-on");
  styleOff.checked = false;
  styleOff.dispatchEvent({ type: "change", target: styleOff, bubbles: true });
  await clickIn(h, byId(h, "btn-doc-toc-fig-options-ok"));
  assert.equal(figDialog.open, true, "neither box checked keeps the dialog open");
  assert.equal(byId(h, "doc-toc-fig-options-status").textContent, "그림 목차 만드는 방법을 선택하세요");
  styleOff.checked = true;
  styleOff.dispatchEvent({ type: "change", target: styleOff, bubbles: true });
  const fields = byId(h, "doc-toc-fig-opt-fields-on");
  fields.checked = true;
  fields.dispatchEvent({ type: "change", target: fields, bubbles: true });
  assert.equal(byId(h, "doc-toc-fig-opt-identifier").value, "표", "the document's first TC identifier is preselected");
  assert.equal(byId(h, "doc-toc-fig-opt-style").disabled, false, "both boxes can be checked together like the reference dialog");
  assert.equal(byId(h, "doc-toc-fig-opt-identifier").disabled, false);
  await clickIn(h, byId(h, "btn-doc-toc-fig-options-ok"));
  assert.deepEqual(Array.from(byId(h, "doc-toc-figures-preview").children, (row) => row.querySelector(".doc-toc-pv-title").textContent), ["표 항목", "그림 1. 처음"], "checked boxes merge in document order");
  await clickIn(h, byId(h, "btn-doc-toc-fig-options"));
  const style = byId(h, "doc-toc-fig-opt-style-on");
  style.checked = false;
  style.dispatchEvent({ type: "change", target: style, bubbles: true });
  assert.equal(byId(h, "doc-toc-fig-opt-style").disabled, true);
  byId(h, "doc-toc-fig-opt-identifier").value = "표";
  await clickIn(h, byId(h, "btn-doc-toc-fig-options-ok"));
  assert.equal(figDialog.open, false);
  assert.deepEqual(Array.from(byId(h, "doc-toc-figures-preview").children, (row) => row.querySelector(".doc-toc-pv-title").textContent), ["표 항목"]);
  await clickIn(h, byId(h, "btn-doc-toc-fig-options"));
  assert.equal(byId(h, "doc-toc-fig-opt-fields-on").checked, true, "the options subdialog keeps its draft until confirmed");
  byId(h, "doc-toc-fig-opt-identifier").value = "그림";
  await clickIn(h, byId(h, "doc-toc-fig-options-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  await clickIn(h, byId(h, "btn-doc-toc-fig-options"));
  assert.equal(byId(h, "doc-toc-fig-opt-identifier").value, "표", "cancelling the options subdialog keeps the previous choice");
  await clickIn(h, byId(h, "btn-doc-toc-fig-options-ok"));
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  const figNav = h.editor.querySelector('nav[data-eo-toc-source="captions:그림"]');
  assert.equal(figNav.dataset.tocFigSource, "fields");
  assert.equal(figNav.dataset.tocFigIdentifier, "표");
  assert.equal(figNav.dataset.eoTocSwitches, '\\h \\z \\f "표"');
  assert.deepEqual(Array.from(figNav.querySelectorAll("p[data-eo-toc]"), (p) => p.textContent), ["표 항목"]);
  const savedFig = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor).find((b) => b.toc === 1);
  assert.deepEqual(savedFig.tocSource, { kind: "captions", label: "그림", switches: '\\h \\z \\f "표"' });

  const again = await openTocDialog(h);
  await clickIn(h, again.querySelector('[data-toc-tab="figures"]'));
  await clickIn(h, byId(h, "btn-doc-toc-fig-options"));
  assert.equal(byId(h, "doc-toc-fig-opt-fields-on").checked, true, "the saved figure source is read back from the block");
  assert.equal(byId(h, "doc-toc-fig-opt-style-on").checked, false);
  assert.equal(byId(h, "doc-toc-fig-opt-identifier").value, "표");
  assert.equal(byId(h, "doc-toc-fig-opt-style").disabled, true);
  await clickIn(h, byId(h, "doc-toc-fig-options-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  await clickIn(h, again.querySelector(".dialog-footer [data-dialog-close]"));
});

test("the figure options keep both sources, the paragraph style and the identifier in the field switches", async () => {
  const h = await createRunHarness([p("본문")]);
  const doc = h.document;
  const styled = doc.createElement("p");
  styled.dataset.eoStyle = "제목 1";
  styled.textContent = "스타일 항목";
  doc.getElementById("doc-editor").appendChild(styled);
  const field = doc.createElement("span");
  field.className = "eo-field-code";
  field.setAttribute("contenteditable", "false");
  field.dataset.eoFieldCode = 'TC "필드 항목" \\f "F" \\l 1';
  h.blocks[0].appendChild(field);

  const dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="figures"]'));
  await clickIn(h, byId(h, "btn-doc-toc-fig-options"));
  const styleOn = byId(h, "doc-toc-fig-opt-style-on");
  const fieldsOn = byId(h, "doc-toc-fig-opt-fields-on");
  assert.equal(styleOn.checked, true);
  fieldsOn.checked = true;
  fieldsOn.dispatchEvent({ type: "change", target: fieldsOn, bubbles: true });
  byId(h, "doc-toc-fig-opt-style").value = "제목 1";
  byId(h, "doc-toc-fig-opt-identifier").value = "F";
  await clickIn(h, byId(h, "btn-doc-toc-fig-options-ok"));
  const unordered = Array.from(byId(h, "doc-toc-figures-preview").children, (row) => row.querySelector(".doc-toc-pv-title").textContent).sort((a, b) => a.localeCompare(b, "ko"));
  assert.deepEqual(unordered, ["스타일 항목", "필드 항목"].sort((a, b) => a.localeCompare(b, "ko")));
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  const figNav = h.editor.querySelector('nav[data-eo-toc-source="captions:그림"]');
  assert.equal(figNav.dataset.tocFigSource, "both");
  assert.equal(figNav.dataset.tocFigStyle, "제목 1");
  assert.equal(figNav.dataset.tocFigIdentifier, "F");
  assert.equal(figNav.dataset.eoTocSwitches, '\\h \\z \\t "제목 1,1" \\f "F"');

  // A block opened from a file keeps no data-* option: its field switches decide the sources again.
  const reopened = h.document.createElement("nav");
  reopened.className = "eo-doc-toc";
  reopened.dataset.eoTocSource = "captions:그림";
  reopened.dataset.eoTocSwitches = '\\h \\z \\t "제목 1,1" \\f "F"';
  const opts = h.host.__CONSORSOFFICE_DOC_FIGURES__.optionsOf(reopened);
  assert.equal(opts.source, "both");
  assert.equal(opts.style, "제목 1");
  assert.equal(opts.identifier, "F");
  assert.equal(opts.hyperlinks, true);
  reopened.dataset.eoTocSwitches = "\\z";
  const unlinked = h.host.__CONSORSOFFICE_DOC_FIGURES__.optionsOf(reopened);
  assert.equal(unlinked.hyperlinks, false, "a field without \\h keeps the hyperlink option off");
  assert.equal(unlinked.source, "style");
  reopened.dataset.eoTocSwitches = '\\h \\z \\t "캡션,1" \\f "F"';
  const captionBoth = h.host.__CONSORSOFFICE_DOC_FIGURES__.optionsOf(reopened);
  assert.equal(captionBoth.source, "both", "the caption style with TC fields stays both sources through the field switches");
  assert.equal(captionBoth.style, "캡션");
});

test("the authorities tab reads numeric TA categories, groups repeated citations and keeps the chosen category on rebuild", async () => {
  const h = await createRunHarness([p("본문 하나"), p("본문 둘")]);
  const doc = h.document;
  const field = (code, parent) => {
    const span = doc.createElement("span");
    span.className = "eo-field-code";
    span.setAttribute("contenteditable", "false");
    span.dataset.eoFieldCode = code;
    parent.appendChild(span);
    return span;
  };
  field('TA "Baldwin v. Alberti" \\c 1', h.blocks[0]);
  field('TA "Baldwin v. Alberti" \\c 1', h.blocks[1]);
  field('TA "Clean Air Act" \\c 2', h.blocks[0]);
  const dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="authorities"]'));
  assert.ok(Array.from(byId(h, "doc-toc-auth-categories").children).some((li) => li.dataset.value === "statutes" && li.textContent === "법령"));
  assert.deepEqual(
    Array.from(byId(h, "doc-toc-auth-categories").children, (li) => [li.dataset.value, li.textContent]),
    [["all", "모두"], ["cases", "판례"], ["statutes", "법령"], ["other", "기타 권한"], ["rules", "규칙"], ["treatises", "규약"], ["regulations", "법규"], ["constitutional", "조항"]]
  );
  await clickIn(h, byId(h, "doc-toc-auth-categories").querySelector('li[data-value="statutes"]'));
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  const authNav = h.editor.querySelector('nav[data-eo-toc-source="authorities"]');
  assert.deepEqual(Array.from(authNav.querySelectorAll("p[data-eo-toc]"), (p) => p.textContent), ["Clean Air Act"]);
  assert.equal(authNav.dataset.tocAuthCategory, "statutes");

  const again = await openTocDialog(h);
  await clickIn(h, again.querySelector('[data-toc-tab="authorities"]'));
  assert.equal(byId(h, "doc-toc-auth-categories").querySelector('li[aria-selected="true"]').dataset.value, "statutes", "the rebuilt block keeps its category");
  await clickIn(h, byId(h, "doc-toc-auth-categories").querySelector('li[data-value="cases"]'));
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  const casesNav = h.editor.querySelector('nav[data-eo-toc-source="authorities"]');
  assert.deepEqual(Array.from(casesNav.querySelectorAll("p[data-eo-toc]"), (p) => p.textContent), ["Baldwin v. Alberti"], "repeated citations of one entry make one line");
});

test("the authorities tab keeps the citation formatting only while 원래 설정된 서식을 유지 is checked", async () => {
  const h = await createRunHarness([p("본문 하나")]);
  const doc = h.document;
  const field = (code, italic) => {
    const span = doc.createElement("span");
    span.className = "eo-field-code";
    span.setAttribute("contenteditable", "false");
    span.dataset.eoFieldCode = code;
    if (italic) span.style.fontStyle = "italic";
    h.blocks[0].appendChild(span);
    return span;
  };
  field('TA "Baldwin v. Alberti" \\c 1', true);
  field('TA "Clean Air Act" \\c "기타 권한"');
  field('TA "Treaty One" \\c "조약"');
  let dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="authorities"]'));
  const rows = () => Array.from(byId(h, "doc-toc-auth-preview").querySelectorAll(".doc-toc-pv-row"));
  assert.equal(rows()[0].style.fontStyle || "", "italic", "the preview keeps the mark formatting");
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  let authNav = h.editor.querySelector('nav[data-eo-toc-source="authorities"]');
  let lines = Array.from(authNav.querySelectorAll("p[data-eo-toc]"));
  assert.deepEqual(lines.map((p) => p.textContent), ["Baldwin v. Alberti", "Clean Air Act", "Treaty One"]);
  assert.equal(lines[0].style.fontStyle || "", "italic");
  assert.equal(lines[1].style.fontStyle || "", "");
  assert.equal(lines[2].style.fontStyle || "", "", "an unformatted mark stays plain");

  dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="authorities"]'));
  assert.ok(Array.from(byId(h, "doc-toc-auth-categories").children).some((li) => li.dataset.value === "other" && li.textContent === "기타 권한"));
  await clickIn(h, byId(h, "doc-toc-auth-categories").querySelector('li[data-value="treatises"]'));
  assert.deepEqual(rows().map((r) => r.textContent), ["Treaty One"], "an earlier label in a TA instruction still selects its category");
  await clickIn(h, byId(h, "doc-toc-auth-categories").querySelector('li[data-value="cases"]'));
  assert.equal(rows()[0].style.fontStyle || "", "italic");
  const keep = byId(h, "doc-toc-auth-keep");
  keep.checked = false;
  keep.dispatchEvent({ type: "change", target: keep, bubbles: true });
  assert.equal(rows()[0].style.fontStyle || "", "", "unchecking the box drops the mark formatting from the preview");
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  authNav = h.editor.querySelector('nav[data-eo-toc-source="authorities"]');
  lines = Array.from(authNav.querySelectorAll("p[data-eo-toc]"));
  assert.deepEqual(lines.map((p) => p.textContent), ["Baldwin v. Alberti"]);
  assert.equal(lines[0].style.fontStyle || "", "", "unchecked keep formatting drops the mark formatting");
  assert.equal(authNav.dataset.tocAuthKeep, "false");
});

test("the dialog title follows the active tab and the index tab follows the Korean capture labels", async () => {
  const h = await createRunHarness([p("본문")]);
  const dialog = await openTocDialog(h);
  const title = () => byId(h, "doc-toc-dialog-title").textContent;
  assert.equal(title(), "목차");
  await clickIn(h, dialog.querySelector('[data-toc-tab="index"]'));
  assert.equal(title(), "색인");
  assert.equal(byId(h, "doc-toc-index-category"), null, "the reference index tab has no category row");
  assert.equal(byId(h, "doc-toc-index-right").closest("label").textContent.trim(), "페이지 번호를 오른쪽에 맞춤(B)");
  assert.deepEqual(Array.from(byId(h, "doc-toc-index-format").querySelectorAll("option"), (o) => o.textContent), ["사용자 지정 스타일", "기본형", "장식형", "현대형", "글머리 기호", "공식", "단순"]);
  await clickIn(h, dialog.querySelector('[data-toc-tab="figures"]'));
  assert.equal(title(), "그림 목차");
  assert.equal(byId(h, "doc-toc-figures-right").closest("label").textContent.trim(), "페이지 번호를 오른쪽에 맞춤(R)");
  await clickIn(h, dialog.querySelector('[data-toc-tab="authorities"]'));
  assert.equal(title(), "관련 근거 목차");
  await clickIn(h, dialog.querySelector('[data-toc-tab="toc"]'));
  assert.equal(title(), "목차");
});

test("the index language is kept in the \\z switch and read back from a file block", async () => {
  const h = await createRunHarness([p("사과")]);
  const span = h.document.createElement("span");
  span.className = "eo-field-code";
  span.dataset.eoFieldCode = 'XE "사과"';
  h.blocks[0].appendChild(span);
  const api = h.host.__CONSORSOFFICE_DOC_INDEX__;
  const made = api.applyIndex(h.editor, { columns: 2, rightAlign: true, type: "runin", lang: "en-US" });
  assert.equal(made.nav.dataset.eoTocSwitches, '\\r \\z "1033"');
  delete made.nav.dataset.idxLang;
  delete made.nav.dataset.idxType;
  assert.equal(api.indexOptionsOf(made.nav).lang, "en-US", "the \\z language id survives without a data attribute");
  assert.equal(api.indexOptionsOf(made.nav).type, "runin");
  api.updateIndexes(h.editor);
  const updated = h.editor.querySelector('nav[data-eo-toc-source^="index:"]');
  assert.equal(updated.dataset.idxLang, "en-US");
  assert.equal(updated.dataset.eoTocSwitches, '\\r \\z "1033"');
  const ko = api.applyIndex(h.editor, { columns: 2, rightAlign: true, lang: "ko" }, { old: updated });
  assert.equal(ko.nav.dataset.eoTocSwitches, undefined, "Korean is the engine default and leaves no \\z switch");
});

test("auto mark reads a two-column concordance table and marks every occurrence case-sensitively with its own entry", async () => {
  const h = await createRunHarness([p("사과와 배, 사과잼"), p("API와 api")]);
  const api = h.host.__CONSORSOFFICE_DOC_INDEX__;
  const parsed = api.concordanceEntries([
    {
      type: "table",
      rows: [
        [{ text: "사과" }, { text: "사과:빨강" }],
        [{ text: "배" }, { text: "과일" }],
        [{ text: "API" }, { text: "인터페이스" }],
        [{ text: "없는말" }, { text: "없음" }],
        [{ text: "무시" }, { text: "" }],
      ],
    },
    { type: "paragraph", runs: [{ text: "메모" }] },
  ]);
  assert.deepEqual(parsed.entries.map((e) => [e.term, e.code]), [
    ["사과", 'XE "사과:빨강"'],
    ["배", 'XE "과일"'],
    ["API", 'XE "인터페이스"'],
    ["없는말", 'XE "없음"'],
  ]);
  let undone = 0;
  const env = { document: h.document, editor: h.editor, runs: { withUndo: (fn) => { undone += 1; return fn(); } } };
  assert.deepEqual(api.autoMarkEntries(env, parsed.entries), { count: 4 });
  assert.equal(undone, 1, "one undo entry for the whole pass");
  const marks = Array.from(h.editor.querySelectorAll('[data-eo-field-code^="XE"]'), (el) => el.dataset.eoFieldCode);
  assert.deepEqual(marks, ['XE "사과:빨강"', 'XE "과일"', 'XE "사과:빨강"', 'XE "인터페이스"']);
  assert.equal(h.blocks[0].textContent, "사과와 배, 사과잼", "the body text stays");
  assert.equal(h.blocks[1].textContent, "API와 api", "the lowercase term is not marked");
  assert.equal(api.concordanceEntries([{ type: "paragraph", runs: [{ text: "메모" }] }]).error, "자동 표시 항목 없음");
  assert.equal(api.concordanceEntries([{ type: "table", rows: [[{ text: "한 칸" }]] }]).error, "자동 표시 항목 없음");
});

test("auto mark resolves overlapping concordance terms by the longer one without losing either match", async () => {
  const h = await createRunHarness([p("사과잼과 사과")]);
  const api = h.host.__CONSORSOFFICE_DOC_INDEX__;
  const env = { document: h.document, editor: h.editor, runs: { withUndo: (fn) => fn() } };
  const result = api.autoMarkEntries(env, [
    { term: "사과", code: 'XE "사과"' },
    { term: "사과잼", code: 'XE "사과잼"' },
  ]);
  assert.deepEqual(result, { count: 2 });
  assert.equal(h.blocks[0].textContent, "사과잼과 사과");
  const marks = Array.from(h.editor.querySelectorAll('[data-eo-field-code^="XE"]'), (el) => el.dataset.eoFieldCode);
  assert.deepEqual(marks, ['XE "사과잼"', 'XE "사과"'], "the longer term takes the overlapping span and the separate occurrence still gets its mark");
});

test("the index tab's 자동 표시 chooses a concordance document and marks its entries in the open document", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "DOC");
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  editor.replaceChildren();
  const para = h.document.createElement("p");
  para.textContent = "사과와 배, 사과잼";
  editor.appendChild(para);
  const dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="index"]'));
  const input = byId(h, "doc-index-automark-file");
  assert.ok(input);
  assert.equal(input.getAttribute("accept"), ".docx,.doc,.odt,.rtf");
  h.userClick(byId(h, "btn-doc-toc-index-automark"));
  await flushAsyncTurns(3);
  assert.equal(dialog.open, true, "the toc dialog stays open while the concordance file is chosen");
  assert.equal(byId(h, "doc-xe-dialog").open, false, "auto mark does not open the single entry dialog");
  const file = makeFixtureFile("색인어.docx", { blocks: [{ type: "table", rows: [[{ text: "사과" }, { text: "사과:빨강" }], [{ text: "배" }, { text: "과일" }]] }] });
  input.files = [file];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(40);
  assert.equal(byId(h, "doc-toc-index-status").textContent, "색인 항목 3곳 자동 표시 완료");
  const marks = Array.from(editor.querySelectorAll('[data-eo-field-code^="XE"]'), (el) => el.dataset.eoFieldCode);
  assert.deepEqual(marks, ['XE "사과:빨강"', 'XE "과일"', 'XE "사과:빨강"']);
  const savedCodes = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor).flatMap((b) => b.runs || []).filter((r) => r.fieldCode).map((r) => r.fieldCode);
  assert.deepEqual(savedCodes, ['XE "사과:빨강"', 'XE "과일"', 'XE "사과:빨강"'], "the auto marks are saved as XE fields");
  const bad = makeFixtureFile("표없음.docx", { blocks: [{ type: "paragraph", runs: [{ text: "메모" }] }] });
  input.files = [bad];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(40);
  assert.equal(byId(h, "doc-toc-index-status").textContent, "자동 표시 항목 없음");
  const brokenBytes = new TextEncoder().encode("not a document");
  input.files = [{ name: "손상.docx", size: brokenBytes.length, arrayBuffer: async () => brokenBytes.buffer.slice(0) }];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(40);
  assert.equal(byId(h, "doc-toc-index-status").textContent, "자동 표시 파일을 읽지 못했습니다");
  input.files = [makeFixtureFile("목록.txt", { blocks: [] })];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(10);
  assert.equal(byId(h, "doc-toc-index-status").textContent, "문서 파일을 선택하세요");
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  await flushAsyncTurns(10);
  const nav = editor.querySelector('nav[data-eo-toc-source^="index:"]');
  assert.ok(nav);
  assert.ok(nav.textContent.includes("사과"));
  assert.ok(nav.textContent.includes("과일"));
});

test("auto mark then 확인 updates an existing index with the new marks and keeps its options", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "DOC");
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  editor.replaceChildren();
  const para = h.document.createElement("p");
  para.textContent = "사과와 배, 사과잼";
  editor.appendChild(para);
  const before = h.document.createElement("span");
  before.className = "eo-field-code";
  before.setAttribute("contenteditable", "false");
  before.dataset.eoFieldCode = 'XE "배"';
  para.appendChild(before);
  const api = h.host.__CONSORSOFFICE_DOC_INDEX__;
  api.applyIndex(editor, { columns: 2, rightAlign: true, type: "runin", lang: "en-US" });
  const dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="index"]'));
  assert.equal(byId(h, "doc-toc-dialog-title").textContent, "색인");
  const input = byId(h, "doc-index-automark-file");
  const file = makeFixtureFile("색인어.docx", { blocks: [{ type: "table", rows: [[{ text: "사과" }, { text: "사과:빨강" }], [{ text: "배" }, { text: "과일" }]] }] });
  input.files = [file];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(40);
  assert.equal(byId(h, "doc-toc-index-status").textContent, "색인 항목 3곳 자동 표시 완료");
  await clickIn(h, byId(h, "btn-doc-toc-apply"));
  await flushAsyncTurns(10);
  const nav = editor.querySelector('nav[data-eo-toc-source^="index:"]');
  assert.ok(nav);
  assert.equal(editor.querySelectorAll('nav[data-eo-toc-source^="index:"]').length, 1, "the existing index is replaced, not duplicated");
  assert.equal(nav.dataset.eoTocSource, "index:2:1");
  assert.equal(nav.dataset.idxType, "runin");
  assert.equal(nav.dataset.idxLang, "en-US");
  assert.equal(nav.dataset.eoTocSwitches, '\\r \\z "1033"');
  const text = nav.textContent;
  assert.ok(text.includes("사과"), "the auto-marked term updates the index");
  assert.ok(text.includes("과일"), "the existing mark and the auto-marked sub entry both stay");
  assert.ok(text.includes("빨강"));
});

test("auto mark reports empty, oversized and over-limit concordance files and keeps the status when the picker is cancelled", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "DOC");
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  editor.replaceChildren();
  const para = h.document.createElement("p");
  para.textContent = "사과 ".repeat(501).trim();
  editor.appendChild(para);
  const dialog = await openTocDialog(h);
  await clickIn(h, dialog.querySelector('[data-toc-tab="index"]'));
  const input = byId(h, "doc-index-automark-file");
  const status = () => byId(h, "doc-toc-index-status").textContent;
  const pick = async (file) => {
    input.files = file ? [file] : [];
    input.dispatchEvent({ type: "change", target: input });
    await flushAsyncTurns(40);
  };
  await pick(null);
  assert.equal(status(), "", "cancelling the picker leaves the status as it was");
  await pick({ name: "빈.docx", size: 0, arrayBuffer: async () => new ArrayBuffer(0) });
  assert.equal(status(), "빈 파일은 열 수 없습니다");
  await pick({ name: "큰.docx", size: 64 * 1024 * 1024 + 1, arrayBuffer: async () => new ArrayBuffer(0) });
  assert.equal(status(), "파일이 너무 큽니다");
  const rows = Array.from({ length: 201 }, (_, i) => [{ text: "용어" + i }, { text: "항목" + i }]);
  await pick(makeFixtureFile("많음.docx", { blocks: [{ type: "table", rows }] }));
  assert.equal(status(), "자동 표시 항목 한도(200건)를 초과했습니다");
  await pick(makeFixtureFile("사과.docx", { blocks: [{ type: "table", rows: [[{ text: "사과" }, { text: "과일" }]] }] }));
  assert.equal(status(), "자동 표시 한도(500건)를 초과했습니다");
  assert.equal(editor.querySelectorAll('[data-eo-field-code^="XE"]').length, 0, "an over-limit pass inserts no mark");
});
