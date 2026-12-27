import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { build, createSelection, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { readText } from "./test-support/read-text.mjs";

// DOC outline and navigation pane contract (PD-920): effective outline levels, heading navigation,
// same-module and module/document state boundaries, internal JSON/DOCX/ODT roundtrip and hostile input guards.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const byId = (h, id) => h.document.getElementById(id);
const rowsOf = (h, listId = "outline-list") => [...byId(h, listId).querySelectorAll(".outline-item")];
const savedBlocks = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);

async function openDoc(blocks = []) {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search: "?module=DOC&win=w-doc-outline-" + Math.random().toString(36).slice(2) });
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  switchModule(h.document, "DOC");
  await flushAsyncTurns(4);
  editor.replaceChildren();
  const built = blocks.map((spec) => {
    if (spec.tag === "outline-p") {
      const el = h.document.createElement("p");
      el.textContent = spec.text;
      el.dataset.eoOutline = String(spec.level);
      editor.appendChild(el);
      return el;
    }
    if (spec.tag === "chrome") {
      const section = h.document.createElement("section");
      if (spec.header) section.dataset.eoHf = spec.header;
      if (spec.notes) section.dataset.eoNotes = spec.notes;
      if (spec.comments !== undefined) section.dataset.eoComments = spec.comments;
      const heading = h.document.createElement("h2");
      heading.textContent = spec.text;
      section.appendChild(heading);
      editor.appendChild(section);
      return section;
    }
    return build(h.document, editor, spec);
  });
  await flushAsyncTurns(4);
  return { ...h, editor, blocks: built, selection };
}

test("outline pane uses effective outline levels, includes outline paragraphs, excludes chrome and keeps the active heading", async () => {
  const h = await openDoc([
    { tag: "h1", children: ["1장 개요"] },
    { tag: "outline-p", level: 2, text: "개요 문단" },
    { tag: "h2", children: ["1.1 배경"] },
    { tag: "h2", data: { eoOutline: "4" }, children: ["수준 덮어쓰기"] },
    { tag: "chrome", header: "header", text: "머리글 제목" },
    { tag: "chrome", header: "footer", text: "바닥글 제목" },
    { tag: "chrome", notes: "footnote", text: "각주 제목" },
    { tag: "chrome", comments: "", text: "메모 제목" },
    { tag: "outline-p", level: 3, text: "  " },
    p("본문"),
  ]);
  const d = h.document;
  const override = h.editor.querySelectorAll("h2")[1];
  override.dataset.eoOutline = "4";
  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  const rows = rowsOf(h);
  assert.deepEqual(rows.map((row) => row.textContent), ["1장 개요", "개요 문단", "1.1 배경", "수준 덮어쓰기"]);
  assert.deepEqual(rows.map((row) => row.dataset.eoLevel), ["1", "2", "2", "4"]);
  assert.equal(rows[0].classList.contains("active"), true);

  const scrolled = [];
  for (const el of h.editor.querySelectorAll("h1, h2, p[data-eo-outline]")) el.scrollIntoView = () => scrolled.push(el.textContent);
  h.userClick(rows[1]);
  assert.deepEqual(scrolled, ["개요 문단"]);
  assert.deepEqual(rows.map((row) => row.classList.contains("active")), [false, true, false, false]);

  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  assert.deepEqual(rowsOf(h).map((row) => row.classList.contains("active")), [false, true, false, false], "same-module refresh keeps the chosen outline item");

  const removed = h.editor.querySelector("p[data-eo-outline]");
  removed.remove();
  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  assert.equal(rowsOf(h)[0].classList.contains("active"), true, "removed active item falls back to the first entry");
});

test("outline pane caps an excessive heading list fail-closed", async () => {
  const h = await openDoc([]);
  const fragment = h.document.createElement("div");
  for (let i = 0; i < h.host.__CONSORSOFFICE_DOC_NAV_PANE__.MAX_OUTLINE_ITEMS + 25; i += 1) {
    const el = h.document.createElement("h2");
    el.textContent = "제목 " + i;
    fragment.appendChild(el);
  }
  h.editor.replaceChildren(...fragment.childNodes);
  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);
  assert.equal(rowsOf(h).length, h.host.__CONSORSOFFICE_DOC_NAV_PANE__.MAX_OUTLINE_ITEMS);
});

test("TOC uses outline levels, keeps caption anchors, roundtrips the target and rejects dead or corrupt references", async () => {
  const h = await openDoc([
    { tag: "h1", children: ["제목"] },
    { tag: "outline-p", level: 2, text: "개요 문단" },
    { tag: "outline-p", level: 4, text: "깊은 문단" },
    { tag: "chrome", header: "header", text: "머리글 제목" },
  ]);
  const d = h.document;
  const caption = d.createElement("p");
  caption.id = "eo-h-100";
  caption.dataset.eoCaption = "1";
  caption.textContent = "그림 1";
  h.editor.appendChild(caption);
  const api = h.host.__CONSORSOFFICE_DOC_TOC__;
  const res = api.applyToc(h.editor, 3);
  assert.equal(res.changed, true);
  assert.equal(res.count, 2);
  const nav = h.editor.querySelector("nav.eo-doc-toc");
  assert.deepEqual([...nav.querySelectorAll("p[data-eo-toc]")].map((entry) => [Number(entry.dataset.eoToc), entry.textContent]), [
    [0, "목차"], [1, "제목"], [2, "개요 문단"],
  ]);
  const outlineP = h.editor.querySelector('p[data-eo-outline="2"]');
  assert.equal(outlineP.id, "eo-h-2");
  assert.equal(caption.id, "eo-h-100", "a caption id is not an outline heading id");

  const entry = nav.querySelectorAll("p[data-eo-toc]")[2];
  assert.equal(api.headingFor(h.editor, entry), outlineP);
  const scrolled = [];
  outlineP.scrollIntoView = () => scrolled.push(outlineP.textContent);
  entry.querySelector("a").dispatchEvent({ type: "click", target: entry.querySelector("a") });
  assert.deepEqual(scrolled, ["개요 문단"]);
  assert.equal(h.selection.getRangeAt(0).startContainer, outlineP);

  const blocks = savedBlocks(h);
  const outlineBlock = blocks.find((block) => block.bookmark === 2);
  assert.equal(outlineBlock?.outline, 2);
  assert.equal(outlineBlock?.bookmark, 2);
  const tocEntryBlock = blocks.find((block) => block.toc === 2);
  assert.equal(tocEntryBlock?.runs?.[0]?.link, "#_Toc2");

  const opened = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  await pickFile(opened.document, makeFixtureFile("개요.docx", { blocks }));
  const openedEditor = byId(opened, "doc-editor");
  const restored = openedEditor.querySelector('p[data-eo-outline="2"]');
  assert.ok(restored);
  assert.equal(restored.id, "eo-h-2");
  assert.equal(opened.host.__CONSORSOFFICE_DOC_TOC__.headingFor(openedEditor, openedEditor.querySelectorAll("nav.eo-doc-toc p[data-eo-toc]")[2]), restored);
  assert.deepEqual(opened.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(openedEditor), blocks);

  assert.deepEqual(api.collectHeadings(null, 3), { error: "제목 없음" });
  assert.equal(api.headingFor(h.editor, null), null);
  const dead = d.createElement("p");
  dead.dataset.eoToc = "1";
  dead.textContent = "없는 제목";
  assert.equal(api.headingFor(h.editor, dead), null);
  const corruptLevel = d.createElement("p");
  corruptLevel.dataset.eoToc = "NaN";
  corruptLevel.textContent = "제목";
  assert.equal(api.headingFor(h.editor, corruptLevel), null);
});

test("paragraph outline level applies in the dialog, saves through internal JSON and rejects corrupted values", async () => {
  const h = await openDoc([p("가나다"), { tag: "h1", children: ["제목"] }]);
  const d = h.document;
  const target = h.editor.querySelector("p");
  h.selection.addRange(rangeOf(textNodeOf(target), 0, textNodeOf(target), 0));
  d.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  h.userClick(studioItem(d, "para-dialog"));
  await flushAsyncTurns(4);
  byId(h, "doc-paragraph-outline").value = "3";
  byId(h, "doc-paragraph-outline").dispatchEvent(new Event("change", { bubbles: true }));
  h.userClick(byId(h, "btn-doc-paragraph-apply"));
  await flushAsyncTurns(6);
  assert.equal(target.dataset.eoOutline, "3");
  assert.equal(savedBlocks(h)[0].outline, 3);

  for (const bad of ["0", "10", "2.5", "NaN", "Infinity", "1\u0000", "9" + "9".repeat(30)]) {
    target.dataset.eoOutline = bad;
    assert.equal(savedBlocks(h)[0].outline, undefined, `corrupt outline ${JSON.stringify(bad)} is not saved`);
  }
  target.dataset.eoOutline = "3";
  h.editor.querySelector("h1").dataset.eoOutline = "1";
  const blocks = savedBlocks(h);
  assert.equal(blocks[0].outline, 3);
  assert.equal(blocks[1].heading, 1);
  assert.equal(blocks[1].outline, 1);

  const opened = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  await pickFile(opened.document, makeFixtureFile("개요.docx", {
    blocks: [
      { type: "paragraph", runs: [{ text: "문단" }], outline: 2 },
      { type: "paragraph", runs: [{ text: "문자열" }], outline: "3" },
      { type: "paragraph", runs: [{ text: "영" }], outline: 0 },
      { type: "paragraph", runs: [{ text: "과대" }], outline: 10 },
      { type: "paragraph", runs: [{ text: "소수" }], outline: 2.5 },
      { type: "paragraph", runs: [{ text: "불리언" }], outline: true },
      { type: "paragraph", runs: [{ text: "객체" }], outline: { level: 2 } },
      { type: "paragraph", heading: 1, runs: [{ text: "제목" }], outline: 1 },
    ],
  }));
  const openedEditor = byId(opened, "doc-editor");
  const outlined = [...openedEditor.querySelectorAll("[data-eo-outline]")];
  assert.deepEqual(outlined.map((el) => [el.textContent, el.dataset.eoOutline]), [["문단", "2"], ["제목", "1"]]);
  const again = opened.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(openedEditor);
  assert.equal(again[0].outline, 2);
  assert.equal(again[1].outline, undefined);
  assert.equal(again.at(-1).heading, 1);
  assert.equal(again.at(-1).outline, 1);
});

test("navigation pane keeps same-module tab/search state and clears it on module or document switch", async () => {
  const h = await openDoc([
    { tag: "h1", children: ["1장"] },
    p("사과 항목"),
    p("바나나 항목"),
  ]);
  const d = h.document;
  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  h.userClick(byId(h, "doc-nav-tab-results"));
  const input = byId(h, "doc-nav-search-input");
  input.value = "사과";
  input.dispatchEvent({ type: "input", target: input });
  assert.equal(byId(h, "doc-nav-search-count").textContent, "1개 결과");
  assert.equal(rowsOf(h, "doc-nav-search-list").length, 1);

  // Same-module refresh keeps the results tab and recomputes against the current document.
  h.editor.appendChild(Object.assign(d.createElement("p"), { textContent: "사과 추가" }));
  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-nav-tab-results").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "doc-nav-pane-results").hidden, false);
  assert.equal(input.value, "사과");
  assert.equal(byId(h, "doc-nav-search-count").textContent, "2개 결과");
  assert.equal(rowsOf(h, "doc-nav-search-list").length, 2);

  // Closing and reopening the docked pane keeps the same-module state; a trailing timer still owns the old query.
  h.userClick(byId(h, "outline-dialog")?.querySelector?.(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
  input.value = "사과 추";
  input.dispatchEvent({ type: "input", target: input });
  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  assert.equal(input.value, "사과 추");
  assert.equal(byId(h, "doc-nav-tab-results").getAttribute("aria-selected"), "true");

  // Switching modules closes the pane and cancels/clears the old search state before the debounce window ends.
  switchModule(d, "SHEET");
  await flushAsyncTurns(8);
  h.advanceTimers(500);
  assert.equal(byId(h, "outline-dialog").open, false);
  assert.equal(input.value, "");
  assert.equal(byId(h, "doc-nav-search-count").textContent, "");
  assert.equal(rowsOf(h, "doc-nav-search-list").length, 0);

  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "outline-dialog-title").textContent, "문서 개요");
  assert.equal(byId(h, "doc-nav-tabs").hidden, true);
  assert.equal(byId(h, "outline-dialog").classList.contains("doc-outline"), false);

  switchModule(d, "DOC");
  await flushAsyncTurns(8);
  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "outline-dialog-title").textContent, "탐색");
  assert.equal(byId(h, "doc-nav-tabs").hidden, false);
  assert.equal(byId(h, "doc-nav-tab-headings").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "doc-nav-pane-results").hidden, true);
  assert.equal(input.value, "");
  assert.deepEqual(rowsOf(h).map((row) => row.textContent), ["1장"]);

  // Opening another document in the same module also clears the previous search/tab state.
  const fresh = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  await pickFile(fresh.document, makeFixtureFile("첫문서.docx", {
    blocks: [
      { type: "paragraph", heading: 1, runs: [{ text: "첫 제목" }] },
      { type: "paragraph", runs: [{ text: "사과 항목" }] },
    ],
  }));
  fresh.userClick(studioItem(fresh.document, "view-outline"));
  await flushAsyncTurns(4);
  fresh.userClick(byId(fresh, "doc-nav-tab-results"));
  const freshInput = byId(fresh, "doc-nav-search-input");
  freshInput.value = "사과";
  freshInput.dispatchEvent({ type: "input", target: freshInput });
  assert.equal(rowsOf(fresh, "doc-nav-search-list").length, 1);
  await pickFile(fresh.document, makeFixtureFile("새문서.docx", {
    blocks: [
      { type: "paragraph", heading: 1, runs: [{ text: "새 제목" }] },
      { type: "paragraph", runs: [{ text: "새 본문" }] },
    ],
  }));
  assert.equal(freshInput.value, "");
  assert.equal(byId(fresh, "doc-nav-search-count").textContent, "");
  assert.equal(rowsOf(fresh, "doc-nav-search-list").length, 0);
  assert.equal(byId(fresh, "doc-nav-tab-headings").getAttribute("aria-selected"), "true");
  assert.deepEqual(rowsOf(fresh).map((row) => row.textContent), ["새 제목"]);
});

test("engine outline level contract for internal JSON and DOCX/ODT roundtrip stays wired", () => {
  const wordBlocks = read("crates/consorsoffice-formats/src/rich_word_blocks.rs");
  assert.ok(wordBlocks.includes("pub outline_level: u8"));
  const docxRead = read("crates/consorsoffice-formats/src/doc_engine/docx_read.rs");
  assert.ok(docxRead.includes("out_p.word.outline_level = ol + 1;"));
  const docxWrite = read("crates/consorsoffice-formats/src/doc_engine/docx_write.rs");
  assert.ok(docxWrite.includes("<w:outlineLvl w:val=\\\"{}\\\"/>"));
  assert.ok(docxWrite.includes("p.word.outline_level - 1"));
  const odtWrite = read("crates/consorsoffice-formats/src/doc_engine/odt/write_helpers.rs");
  assert.ok(odtWrite.includes("<text:h text:outline-level=\\\"{outline_level}\\\"{style_attr}>"));
  const odt = read("crates/consorsoffice-formats/src/doc_engine/odt/read.rs");
  assert.ok(odt.includes("const MAX_OUTLINE_LEVEL: u8 = 9;"));
  assert.ok(odt.includes("outline_level,"));
  const structured = read("crates/consorsoffice-app/src/convert_structured_blocks.rs");
  assert.ok(structured.includes('field(obj, "outline")'));
  assert.ok(structured.includes('(1..=9).contains(n)'));
  assert.ok(structured.includes(",\\\"outline\\\":{}"));
  const invariants = read("crates/consorsoffice-formats/src/doc_invariants.rs");
  assert.ok(invariants.includes("p.word.outline_level > 9"));
  const lossless = read("crates/consorsoffice-formats/src/docx_lossless.rs");
  assert.ok(lossless.includes("h.u8(p.word.outline_level);"));
});
