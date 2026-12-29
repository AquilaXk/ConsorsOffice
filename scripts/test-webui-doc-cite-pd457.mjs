import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 인용 삽입, 원본 관리, 인용 스타일, 참고 문헌 삽입·업데이트 and WordArt of the word processor window, with the payload they save (PD-457).
// PD-628 locks the confirmed official names and the labels kept without official Korean evidence.

const saved = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
const annotations = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
const select = async (h, range) => {
  h.selection.addRange(range);
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
};
const caretAt = (h, node, offset) => select(h, rangeOf(node, offset, node, offset));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const byId = (h, id) => h.document.getElementById(id);
const click = async (h, id) => {
  h.userClick(byId(h, id));
  await flushAsyncTurns(8);
};
const feedback = (h) => byId(h, "status-command-feedback").textContent;
const fields = (h) => Array.from(h.editor.querySelectorAll('[data-eo-field-code^="CITATION"]'));

// A new source through 인용 삽입 > 새 원본 추가…: the form is filled and confirmed.
async function addSource(h, { type = "Book", authors, tag = "", values }) {
  await run(h, "insert-citation");
  await click(h, "btn-doc-cite-new");
  assert.equal(byId(h, "doc-source-dialog").open, true);
  byId(h, "doc-src-type").value = type;
  byId(h, "doc-src-type").dispatchEvent({ type: "change", target: byId(h, "doc-src-type"), bubbles: true });
  byId(h, "doc-src-authors").value = authors;
  byId(h, "doc-src-tag").value = tag;
  for (const [name, value] of Object.entries(values)) byId(h, "doc-src-f-" + name).value = value;
  await click(h, "btn-doc-src-ok");
}

test("the new commands are in the menus of the word processor window", async () => {
  const h = await createRunHarness([p("가")]);
  const labels = {
    "insert-citation": "인용 삽입…",
    "cite-manage": "원본 관리…",
    "cite-style-apa": "APA",
    "cite-style-mla": "MLA",
    "cite-style-chicago": "Chicago",
    "cite-style-ieee": "IEEE",
    "bibliography-insert": "참고 문헌 삽입",
    "bibliography-update": "참고 문헌 업데이트",
    "insert-wordart": "WordArt…",
  };
  for (const [cmd, label] of Object.entries(labels)) {
    assert.equal(studioItem(h.document, cmd)?.querySelector(".md-label")?.textContent, label, cmd);
  }
});

test("인용 삽입 with a new source puts the CITATION field in the text and the list in the document settings", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  // A tab typed or pasted into a field is one space: the engine refuses control characters.
  await addSource(h, { authors: "Smith, John", values: { Title: "Deep\tWork", Year: "2020", Publisher: "Hanbit" } });
  assert.equal(byId(h, "doc-source-dialog").open, false);
  const [field] = fields(h);
  assert.equal(field.dataset.eoFieldCode, "CITATION Smi20 \\l 1042");
  assert.equal(field.textContent, "(Smith, 2020)");
  const list = annotations(h).bibliography;
  assert.equal(list.style, "APA");
  assert.deepEqual(list.sources[0], { tag: "Smi20", type: "Book", authors: [{ last: "Smith", first: "John", middle: "" }], fields: { Title: "Deep Work", Year: "2020", Publisher: "Hanbit" } });
  const runs = saved(h)[0].runs;
  assert.deepEqual(runs.find((r) => r.fieldCode)?.text, "(Smith, 2020)");
  assert.equal(runs.find((r) => r.fieldCode).fieldCode, "CITATION Smi20 \\l 1042");
});

test("the form keeps its dialog open with the reason when the source is not valid", async () => {
  const h = await createRunHarness([p("본문")]);
  await caretAt(h, h.blocks[0].firstChild, 1);
  await addSource(h, { authors: "", values: { Title: "" } });
  assert.equal(byId(h, "doc-source-dialog").open, true);
  assert.equal(byId(h, "doc-src-status").textContent, "저자나 제목을 입력하세요");
  byId(h, "doc-src-authors").value = "A";
  byId(h, "doc-src-tag").value = "a b";
  await click(h, "btn-doc-src-ok");
  assert.match(byId(h, "doc-src-status").textContent, /태그 이름은/);
  assert.equal(annotations(h).bibliography, undefined);
  assert.equal(fields(h).length, 0);
});

test("a missing source or a placeholder takes no bibliography number and no entry", async () => {
  const h = await createRunHarness([p("본문")]);
  const sources = [
    { tag: "Smi20", type: "Book", authors: [{ last: "Smith", first: "J", middle: "" }], fields: { Title: "Deep Work", Year: "2020" } },
    { tag: "Doe19", type: "JournalArticle", authors: [{ last: "Doe", first: "J", middle: "" }], fields: { Title: "On Sorting", JournalName: "J", Year: "2019" } },
  ];
  h.editor.dataset.eoWordMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__.packWordMeta({ bibliography: { style: "IEEE", sources } });
  const field = (tag) => {
    const span = h.document.createElement("span");
    span.dataset.eoFieldCode = "CITATION " + tag + " \\l 1042";
    return span;
  };
  h.blocks[0].replaceChildren(field("Ghost"), field("Smi20"), field("Doe19"));
  const nav = h.document.createElement("nav");
  nav.className = "eo-doc-toc";
  nav.dataset.eoTocSource = "bibliography";
  h.editor.appendChild(nav);
  const result = h.host.__CONSORSOFFICE_DOC_CITE__.refresh(h.editor);
  assert.equal(result.citations, 3);
  assert.equal(result.blocks, 1);
  assert.deepEqual(fields(h).map((f) => f.textContent), ["오류! 원본을 찾을 수 없습니다.", "[1]", "[2]"]);
  const entries = Array.from(h.editor.querySelectorAll('nav[data-eo-toc-source="bibliography"] p'), (el) => el.textContent);
  assert.deepEqual(entries.map((text) => text.slice(0, 4)), ["[1] ", "[2] "]);
  const direct = h.host.__CONSORSOFFICE_DOC_CITE__.buildBibliography(
    h.document, { style: "IEEE", sources }, ["Ghost", "Smi20", "Smi20", "Doe19"], new Map(sources.map((s) => [s.tag, s])), null
  );
  assert.deepEqual(Array.from(direct.querySelectorAll("p"), (el) => el.textContent.slice(0, 4)), ["[1] ", "[2] "]);
});

test("the form refuses an author name past the bound, over 20 authors, and a long organization", async () => {
  const h = await createRunHarness([p("본문")]);
  await caretAt(h, h.blocks[0].firstChild, 1);
  await run(h, "insert-citation");
  await click(h, "btn-doc-cite-new");
  byId(h, "doc-src-f-Title").value = "제목";
  byId(h, "doc-src-authors").value = "A".repeat(129) + ", John";
  await click(h, "btn-doc-src-ok");
  assert.equal(byId(h, "doc-source-dialog").open, true);
  assert.equal(byId(h, "doc-src-status").textContent, "이름은 128자 이하여야 합니다");
  byId(h, "doc-src-authors").value = Array.from({ length: 21 }, (_, i) => "A" + i).join(";");
  await click(h, "btn-doc-src-ok");
  assert.equal(byId(h, "doc-source-dialog").open, true);
  assert.equal(byId(h, "doc-src-status").textContent, "저자는 20명까지 넣을 수 있습니다");
  byId(h, "doc-src-authors").value = "B".repeat(513);
  await click(h, "btn-doc-src-ok");
  assert.equal(byId(h, "doc-source-dialog").open, true);
  assert.equal(byId(h, "doc-src-status").textContent, "항목은 512자 이하여야 합니다");
  assert.equal(annotations(h).bibliography, undefined);
  assert.equal(fields(h).length, 0);
});

test("참고 문헌 삽입 lists the cited sources, and a style change writes citations and the block again", async () => {
  const h = await createRunHarness([p("가나다"), p("라마바")]);
  await caretAt(h, h.blocks[0].firstChild, 1);
  await addSource(h, { authors: "Smith, John", values: { Title: "Deep Work", Year: "2020", Publisher: "Hanbit" } });
  await caretAt(h, h.blocks[1].firstChild, 1);
  await addSource(h, { type: "JournalArticle", authors: "Doe, Jane", values: { Title: "On Sorting", JournalName: "Journal of Order", Year: "2019", Volume: "12", Issue: "3", Pages: "45-67" } });
  await caretAt(h, h.editor.lastChild.lastChild ?? h.editor.lastChild, 0);
  await run(h, "bibliography-insert");
  assert.equal(feedback(h), "참고 문헌 2항목");
  const nav = h.editor.querySelector('nav.eo-doc-toc[data-eo-toc-source="bibliography"]');
  assert.ok(nav, "the block names its source");
  assert.deepEqual(Array.from(nav.querySelectorAll("p"), (e) => e.textContent), [
    "Doe, J. (2019). On Sorting. Journal of Order, 12(3), 45-67.",
    "Smith, J. (2020). Deep Work. Hanbit.",
  ]);
  assert.equal(h.editor.querySelector("h1").textContent, "참고 문헌");
  assert.equal(nav.querySelector("i").textContent, "Journal of Order", "the journal is italic in APA");
  const entries = saved(h).filter((b) => b.toc === 1);
  assert.deepEqual(entries.map((b) => b.tocSource), [{ kind: "bibliography" }, { kind: "bibliography" }]);
  assert.equal(entries[1].runs.filter((r) => r.italic).map((r) => r.text).join(""), "Deep Work");

  await run(h, "cite-style-ieee");
  assert.deepEqual(fields(h).map((f) => f.textContent), ["[1]", "[2]"]);
  assert.equal(h.editor.querySelectorAll('nav[data-eo-toc-source="bibliography"]').length, 1, "the block is replaced, not added");
  assert.deepEqual(Array.from(h.editor.querySelectorAll("nav p"), (e) => e.textContent.slice(0, 4)), ["[1] ", "[2] "]);
  assert.equal(annotations(h).bibliography.style, "IEEE");
  await run(h, "cite-style-mla");
  assert.deepEqual(fields(h).map((f) => f.textContent), ["(Smith)", "(Doe)"]);
  assert.match(feedback(h), /인용 스타일: MLA/);
});

test("참고 문헌 삽입 with no citation says so and adds nothing", async () => {
  const h = await createRunHarness([p("본문")]);
  await caretAt(h, h.blocks[0].firstChild, 0);
  await run(h, "bibliography-insert");
  assert.equal(feedback(h), "인용한 원본이 없습니다");
  assert.equal(h.editor.querySelector("nav"), null);
  await run(h, "bibliography-update");
  assert.equal(feedback(h), "업데이트할 참고 문헌이 없습니다");
});

test("원본 관리 edits a source (its citations follow a new tag), and a deleted source leaves its citation with an error", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await addSource(h, { authors: "Smith, John", values: { Title: "Deep Work", Year: "2020" } });
  await run(h, "cite-manage");
  assert.equal(byId(h, "doc-sources-dialog").open, true);
  const items = byId(h, "doc-sources-current-list").children;
  assert.equal(items.length, 1);
  items[0].dispatchEvent({ type: "click", target: items[0], bubbles: true });
  await click(h, "btn-doc-sources-edit");
  assert.equal(byId(h, "doc-src-authors").value, "Smith, John");
  assert.equal(byId(h, "doc-src-f-Title").value, "Deep Work");
  byId(h, "doc-src-f-Year").value = "2021";
  byId(h, "doc-src-tag").value = "Smith21";
  await click(h, "btn-doc-src-ok");
  assert.equal(fields(h)[0].dataset.eoFieldCode, "CITATION Smith21 \\l 1042");
  assert.equal(fields(h)[0].textContent, "(Smith, 2021)");
  assert.deepEqual(annotations(h).bibliography.sources.map((s) => s.tag), ["Smith21"]);

  byId(h, "doc-sources-current-list").children[0].dispatchEvent({ type: "click", target: byId(h, "doc-sources-current-list").children[0], bubbles: true });
  await click(h, "btn-doc-sources-delete");
  assert.equal(annotations(h).bibliography, undefined);
  assert.equal(fields(h)[0].textContent, "오류! 원본을 찾을 수 없습니다.");
});

test("a citation field of a file reads as a field only with a safe tag", async () => {
  const h = await createRunHarness([p("가")]);
  const model = h.host.__CONSORSOFFICE_DOC_WORD_MODEL__;
  assert.equal(model.isFieldCode("CITATION Smi20 \\l 1042"), true);
  for (const bad of ["CITATION", "CITATION a<b \\l 1042", 'CITATION "x"', "CITATION " + "k".repeat(300)]) assert.equal(model.isFieldCode(bad), false, bad);
});

test("a flood of citations is written again in one pass over the fields and one lookup per field", async () => {
  const h = await createRunHarness([p("본문")]);
  const sources = Array.from({ length: 200 }, (_, i) => ({ tag: "S" + i, type: "Book", authors: [{ last: "Au" + i, first: "X", middle: "" }], fields: { Title: "T" + i, Year: "2020" } }));
  h.editor.dataset.eoWordMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__.packWordMeta({ bibliography: { style: "APA", sources } });
  const block = h.blocks[0];
  block.replaceChildren(
    ...Array.from({ length: 1500 }, (_, i) => {
      const span = h.document.createElement("span");
      span.dataset.eoFieldCode = `CITATION S${i % 200} \\l 1042`;
      span.textContent = "";
      return span;
    })
  );
  const format = h.host.__CONSORSOFFICE_DOC_CITE_FORMAT__;
  let calls = 0;
  const original = format.citation;
  format.citation = (...args) => ((calls += 1), original(...args));
  let scans = 0;
  const query = h.editor.querySelectorAll.bind(h.editor);
  h.editor.querySelectorAll = (...args) => ((scans += 1), query(...args));
  const result = h.host.__CONSORSOFFICE_DOC_CITE__.refresh(h.editor);
  assert.equal(result.citations, 1500);
  assert.equal(calls, 1500, "one formatting per field");
  assert.ok(scans <= 3, "scans of the document: " + scans);
  assert.equal(fields(h)[7].textContent, "(Au7, 2020)");
});

// ---- WordArt

test("WordArt puts a text box without outline whose run carries the style's effects, and the payload keeps them", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "insert-wordart");
  assert.equal(byId(h, "doc-wa-gallery").open, true);
  const styles = h.host.__CONSORSOFFICE_SLIDE_WORDART__.STYLES;
  const buttons = byId(h, "doc-wa-grid").children;
  assert.equal(buttons.length, styles.length);
  // The first styles with an outline and a shadow.
  const index = styles.findIndex((s) => s.outline && s.shadow);
  buttons[index].dispatchEvent({ type: "click", target: buttons[index], bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-wa-gallery").open, true);
  h.userClick(byId(h, "btn-doc-wa-ok"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-wa-gallery").open, false);
  const box = h.editor.querySelector(".eo-textbox");
  assert.ok(box, "the text box is in the text");
  assert.equal(box.dataset.eoTbBorder, undefined, "no outline");
  assert.equal(box.textContent, "여기에 텍스트 입력");
  assert.equal(feedback(h), "WordArt 삽입 완료");
  const style = styles[index];
  const textBox = saved(h)[0].textBoxes[0];
  const wordRun = textBox.paragraphs[0].runs[0];
  assert.equal(wordRun.sizeHalfPt, 80);
  assert.equal(wordRun.textFillColor, style.fill);
  assert.equal(wordRun.textOutlineColor, style.outline.color);
  assert.equal(wordRun.textShadow, true);
  assert.equal(textBox.border, false);
});

// ---- PD-453: 인용 삽입의 새 자리 표시자 추가, 인용 편집, 모든 참고 문헌 필드 표시 and the full style list ----

test("모든 참고 문헌 필드 표시 reveals every field and keeps it on the saved source", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "insert-citation");
  await click(h, "btn-doc-cite-new");
  const visible = () => Array.from(byId(h, "doc-src-fields").querySelectorAll('input[id^="doc-src-f-"]')).map((i) => i.id.slice("doc-src-f-".length));
  assert.deepEqual(visible(), ["Title", "Year", "City", "Publisher"], "book fields only by default");
  byId(h, "doc-src-f-Title").value = "깊은 작업";
  const all = byId(h, "doc-src-show-all");
  all.checked = true;
  all.dispatchEvent({ type: "change", target: all, bubbles: true });
  const allNames = visible();
  assert.ok(allNames.includes("YearAccessed") && allNames.includes("URL") && allNames.includes("Comments"), "every bibliography field is shown");
  assert.equal(byId(h, "doc-src-f-Title").value, "깊은 작업", "typed values survive showing every field");
  byId(h, "doc-src-authors").value = "Smith, John";
  byId(h, "doc-src-f-Year").value = "2020";
  byId(h, "doc-src-f-Comments").value = "추가 메모";
  await click(h, "btn-doc-src-ok");
  assert.deepEqual(annotations(h).bibliography.sources[0].fields, { Title: "깊은 작업", Year: "2020", Comments: "추가 메모" });
  assert.equal(fields(h).length, 1);
});

test("새 자리 표시자 추가 puts a placeholder citation in one undo step", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "insert-citation");
  assert.equal(byId(h, "btn-doc-cite-placeholder").textContent.trim(), "새 자리 표시자 추가(P)…");
  await click(h, "btn-doc-cite-placeholder");
  assert.equal(byId(h, "doc-placeholder-dialog").open, true);
  byId(h, "doc-placeholder-name").value = "Placeholder1";
  await click(h, "btn-doc-placeholder-ok");
  assert.equal(fields(h)[0].dataset.eoFieldCode, "CITATION Placeholder1 \\l 1042");
  assert.equal(annotations(h).bibliography, undefined, "a placeholder alone is no source of the document");
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(10);
  assert.equal(fields(h).length, 0, "one undo takes the placeholder citation back");
  // A second placeholder keeps the next tag.
  const para = h.editor.querySelector("p");
  await caretAt(h, para.firstChild, 2);
  await run(h, "insert-citation");
  await click(h, "btn-doc-cite-placeholder");
  byId(h, "doc-placeholder-name").value = "Placeholder2";
  await click(h, "btn-doc-placeholder-ok");
  assert.equal(fields(h).length, 1);
  h.host.__CONSORSOFFICE_DOC_WORD_FIELDS__.placeCaretAfter(h.document, fields(h)[0]);
  await run(h, "insert-citation");
  await click(h, "btn-doc-cite-placeholder");
  byId(h, "doc-placeholder-name").value = "Placeholder3";
  await click(h, "btn-doc-placeholder-ok");
  assert.deepEqual(fields(h).map((f) => f.dataset.eoFieldCode).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), [
    "CITATION Placeholder2 \\l 1042",
    "CITATION Placeholder3 \\l 1042",
  ]);
});

test("인용 편집 sets pages and hides the author on the field and writes it again in every style, one undo each", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await addSource(h, { authors: "Smith, John", values: { Title: "Deep Work", Year: "2020", Publisher: "Hanbit" } });
  const field = fields(h)[0];
  await caretAt(h, field.firstChild ?? field, 0);
  assert.equal(studioItem(h.document, "citation-edit").querySelector(".md-label").textContent, "인용 편집");
  await run(h, "citation-edit");
  assert.equal(byId(h, "doc-cite-edit-dialog").open, true);
  assert.equal(byId(h, "doc-cite-edit-heading").textContent, "인용 편집");
  byId(h, "doc-cite-edit-page").value = "12-14";
  byId(h, "doc-cite-edit-author").checked = true;
  await click(h, "btn-doc-cite-edit-ok");
  assert.equal(field.dataset.eoFieldCode, "CITATION Smi20 \\l 1042 \\p 12-14 \\s");
  assert.equal(field.textContent, "(2020, pp. 12-14)");
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(10);
  assert.equal(fields(h)[0].dataset.eoFieldCode, "CITATION Smi20 \\l 1042");
  assert.equal(fields(h)[0].textContent, "(Smith, 2020)");
  for (const [style, text] of [["mla", "(12-14)"], ["chicago", "(2020, 12-14)"], ["ieee", "[1, pp. 12-14]"], ["iso690", "(2020, p. 12-14)"]]) {
    let current = fields(h)[0];
    await caretAt(h, current.firstChild ?? current, 0);
    await run(h, "citation-edit");
    byId(h, "doc-cite-edit-page").value = "12-14";
    byId(h, "doc-cite-edit-author").checked = style !== "ieee";
    await click(h, "btn-doc-cite-edit-ok");
    await run(h, "cite-style-" + style);
    assert.equal(fields(h)[0].textContent, text, style);
    current = fields(h)[0];
    await caretAt(h, current.firstChild ?? current, 0);
    await run(h, "citation-edit");
    byId(h, "doc-cite-edit-page").value = "";
    byId(h, "doc-cite-edit-author").checked = false;
    await click(h, "btn-doc-cite-edit-ok");
  }
});

// ---- PD-628: 문서 문구 계약 (공식 확정 이름과 근거 없는 이름 유지) ----

const SOURCE_TYPE_LABELS = [
  "책", "책 섹션", "저널 기사", "정기 간행물 기사", "학술 대회 자료", "보고서", "웹 사이트", "인터넷 사이트 문서",
  "전자 원본", "예술 작품", "음향 녹음", "공연", "영화", "인터뷰", "특허", "사례", "기타",
];
const FIELD_LABELS = [
  "*제목", "*연도", "월", "일", "*출판사", "*도시", "시/도", "국가/지역", "판", "권", "호", "쪽", "URL", "저널 이름",
  "정기 간행물 제목", "책 제목", "학술 대회 이름", "기관", "보고서 종류", "제작사", "인터넷 사이트 제목",
  "액세스한 연도", "액세스한 달", "액세스한 날짜", "설명",
];

test("PD-628: 공식 확정 인용 문구와 실캡처 1:1 대조 계약", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  const doc = h.document;
  const label = (cmd) => studioItem(doc, cmd)?.querySelector(".md-label")?.textContent;
  // 공식 한국어 도움말 72·80에서 확인한 이름.
  assert.equal(label("insert-citation"), "인용 삽입…");
  assert.equal(label("cite-manage"), "원본 관리…");
  assert.equal(studioItem(doc, "cite-style-apa")?.closest(".md-sub")?.querySelector(":scope > .md-label")?.textContent, "스타일");
  assert.equal(label("cite-placeholder"), "새 자리 표시자 추가…");
  assert.equal(label("bibliography-insert"), "참고 문헌 삽입");
  assert.equal(label("bibliography-update"), "참고 문헌 업데이트");
  assert.equal(label("insert-wordart"), "WordArt…");

  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "insert-citation");
  assert.equal(byId(h, "doc-cite-title").textContent, "인용 삽입");
  assert.equal(byId(h, "btn-doc-cite-new").textContent.trim(), "새 원본 추가(S)…");
  assert.equal(byId(h, "btn-doc-cite-placeholder").textContent.trim(), "새 자리 표시자 추가(P)…");
  await click(h, "btn-doc-cite-new");
  assert.equal(byId(h, "doc-src-title").textContent, "원본 만들기");
  assert.equal(doc.querySelector('#doc-source-dialog label[for="doc-src-type"]').textContent, "원본 유형(S)");
  assert.equal(doc.querySelector('#doc-source-dialog label[for="doc-src-tag"]').textContent, "태그 이름(T)");
  assert.equal(byId(h, "doc-src-show-all").closest("label").textContent.trim(), "모든 참고 문헌 필드 표시(A)");
  assert.deepEqual(Array.from(byId(h, "doc-src-type").querySelectorAll("option"), (option) => option.textContent), SOURCE_TYPE_LABELS);
  const all = byId(h, "doc-src-show-all");
  all.checked = true;
  all.dispatchEvent({ type: "change", target: all, bubbles: true });
  assert.deepEqual(Array.from(byId(h, "doc-src-fields").querySelectorAll("label"), (el) => el.textContent), FIELD_LABELS);
  byId(h, "doc-source-dialog").querySelector("[data-dialog-close]").click();
  await flushAsyncTurns(6);

  await run(h, "cite-manage");
  assert.equal(byId(h, "doc-sources-title").textContent, "원본 관리자");
  assert.deepEqual(Array.from(byId(h, "doc-sources-dialog").querySelectorAll(".doc-sources-col > .doc-sources-head"), (el) => el.textContent.trim()), ["마스터 목록", "현재 목록"]);
  assert.deepEqual(Array.from(byId(h, "doc-sources-sort").querySelectorAll("option"), (el) => el.textContent), ["작성자", "제목", "인용 태그 이름", "연도"]);
});

test("PD-628: DOC WordArt gallery uses every name of the slide gallery and the native menu keeps the same wording", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "insert-wordart");
  const styles = h.host.__CONSORSOFFICE_SLIDE_WORDART__.STYLES;
  const tiles = Array.from(byId(h, "doc-wa-grid").children);
  assert.equal(tiles.length, 15);
  assert.deepEqual(tiles.map((button) => button.title), styles.map((style) => style.name));
  assert.deepEqual(tiles.map((button) => button.getAttribute("aria-label")), styles.map((style) => style.name));

  const read = (rel) => readText(fileURLToPath(new URL(rel, import.meta.url)));
  const slideWordArt = read("../crates/consorsoffice-app/ui/slide-wordart.js");
  const docWordArt = read("../crates/consorsoffice-app/ui/doc-wordart.js");
  for (const source of [slideWordArt, docWordArt]) {
    assert.match(source, /button\.title = style\.name;/);
    assert.match(source, /button\.setAttribute\("aria-label", style\.name\);/);
  }
  const items = read("../crates/consorsoffice-desktop/src/native_menu/items_doc.rs");
  for (const text of ["인용 삽입…", "원본 관리…", "새 자리 표시자 추가…", "참고 문헌 삽입", "참고 문헌 업데이트", "WordArt…"]) {
    assert.ok(items.includes(`"${text}"`), text);
  }
  const layout = read("../crates/consorsoffice-desktop/src/native_menu/layout/doc.rs");
  assert.match(layout, /TokenSubmenu\s*\{\s*token:\s*DOC_CITE_STYLE,\s*title:\s*"스타일"/);
});

test("the style list has the ten styles and each writes a citation and bibliography entry", async () => {
  const h = await createRunHarness([p("본문입니다")]);
  const labels = Array.from(h.document.querySelectorAll('.md-item[data-studio-menu-cmd^="cite-style-"] .md-label'), (el) => el.textContent);
  assert.deepEqual(labels, ["APA", "MLA", "Chicago", "IEEE", "GOST", "ISO 690", "GB/T 7714", "Harvard", "SIST 02", "Turabian"]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await addSource(h, { type: "JournalArticle", authors: "Doe, Jane", values: { Title: "On Sorting", JournalName: "Journal of Order", Year: "2019", Volume: "12", Issue: "3", Pages: "45-67" } });
  const ids = { apa: "APA", mla: "MLA", chicago: "Chicago", ieee: "IEEE", gost: "GOST", iso690: "ISO690", gb7714: "GB7714", harvard: "Harvard", sist02: "SIST02", turabian: "Turabian" };
  for (const [command, style] of Object.entries(ids)) {
    await run(h, "cite-style-" + command);
    assert.equal(annotations(h).bibliography.style, style, command);
    assert.ok(fields(h)[0].textContent.length > 0, command);
  }
  await caretAt(h, h.editor.lastChild.lastChild ?? h.editor.lastChild, 0);
  await run(h, "bibliography-insert");
  const entries = () => Array.from(h.editor.querySelectorAll('nav[data-eo-toc-source="bibliography"] p'), (el) => el.textContent);
  assert.equal(entries().length, 1);
  assert.match(entries()[0], /Doe|On Sorting/);
  await run(h, "cite-style-gb7714");
  assert.match(entries()[0], /^\[1\] J\. Doe\. On Sorting\[J\]/);
});
