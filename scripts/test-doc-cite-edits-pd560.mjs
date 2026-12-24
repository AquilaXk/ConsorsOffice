import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// 인용 자리 표시자·인용 편집·원본 관리자 (PD-560): the switches of a citation field (쪽 번호 and the hides of 저자·연도·제목),
// the citation text they write, the 새 자리 표시자 추가 and 인용 편집 dialogs, and the 원본 관리자's 마스터 목록·현재 목록, 복사,
// 검색 and 정렬. The citation field code and `eoWordMeta.bibliography` are what the save keeps.

const ui = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const env = {};
loadUiModule(ui("doc-cite-model.js"), env);
loadUiModule(ui("doc-cite-format.js"), env);
const M = env.__CONSORSOFFICE_DOC_CITE_MODEL__;
const F = env.__CONSORSOFFICE_DOC_CITE_FORMAT__;

const plain = (text) => text.replaceAll(F.ITALIC_ON, "").replaceAll(F.ITALIC_OFF, "");
const person = (last, first = "", middle = "") => ({ last, first, middle });
const book = {
  tag: "Smi20", type: "Book", authors: [person("Smith", "John")],
  fields: { Title: "Deep Work", Year: "2020", Publisher: "Hanbit" },
};
const titleOnly = { tag: "Web24", type: "InternetSite", authors: [], fields: { Title: "Web Page", Year: "2024" } };
const korean = { tag: "김철수20", type: "Book", authors: [person("김철수")], fields: { Title: "한글 책", Year: "2020" } };

function memoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

test("citation switches: 쪽 번호 and the hides of 저자·연도·제목 round-trip in any order", () => {
  assert.equal(M.formatCitationCode({ tag: "Smi20" }), "CITATION Smi20 \\l 1042");
  const code = M.formatCitationCode({ tag: "Smi20", page: "15-20", hideAuthor: true, hideTitle: true, hideYear: true });
  assert.equal(code, "CITATION Smi20 \\l 1042 \\p 15-20 \\s \\t \\y");
  assert.deepEqual(M.parseCitationCode(code), { tag: "Smi20", page: "15-20", hideAuthor: true, hideTitle: true, hideYear: true });
  const shuffled = M.parseCitationCode("CITATION Smi20 \\y \\l 1042 \\t \\p 15 \\s");
  assert.deepEqual(shuffled, { tag: "Smi20", page: "15", hideAuthor: true, hideTitle: true, hideYear: true });
  assert.deepEqual(M.parseCitationCode("CITATION Smi20 \\l 1042"), { tag: "Smi20", page: "", hideAuthor: false, hideTitle: false, hideYear: false });
  assert.equal(M.parseCitationCode("DATE \\@ yyyy"), null);
  assert.equal(M.parseCitationCode("CITATION"), null);
  assert.equal(M.parseCitationCode("CITATION a b"), null);
  assert.equal(M.formatCitationCode({ tag: "a b" }), "");
  assert.equal(M.formatCitationCode({ tag: "Smi20", page: "1 2" }), "CITATION Smi20 \\l 1042", "a page the dialog refuses is not written");
  assert.equal(M.cleanPage(" 15 "), "15");
  for (const page of ["", "1 2", "a\\b", "x".repeat(17), "<b>"]) assert.equal(M.isPage(page), false, JSON.stringify(page));
  for (const page of ["15", "15-20", "iv", "S.4"]) assert.equal(M.isPage(page), true, page);
});

test("APA·MLA·Chicago·IEEE citations show the page number and hide 저자·연도·제목", () => {
  // APA
  assert.equal(F.citation(book, "APA"), "(Smith, 2020)");
  assert.equal(F.citation(book, "APA", 1, { page: "15" }), "(Smith, 2020, p. 15)");
  assert.equal(F.citation(book, "APA", 1, { page: "15-20" }), "(Smith, 2020, pp. 15-20)");
  assert.equal(F.citation(book, "APA", 1, { hideAuthor: true }), "(2020)");
  assert.equal(F.citation(book, "APA", 1, { hideYear: true }), "(Smith)");
  assert.equal(F.citation(book, "APA", 1, { hideAuthor: true, hideYear: true }), "()");
  assert.equal(F.citation(book, "APA", 1, { hideTitle: true }), "(Smith, 2020)", "an authored citation has no title to hide");
  assert.equal(F.citation(titleOnly, "APA"), "(“Web Page”, 2024)");
  assert.equal(F.citation(titleOnly, "APA", 1, { hideTitle: true }), "(2024)");
  assert.equal(F.citation(titleOnly, "APA", 1, { hideAuthor: true }), "(“Web Page”, 2024)", "a source without authors hides no author");
  assert.equal(F.citation(korean, "APA", 1, { page: "3" }), "(김철수, 2020, p. 3)");
  // MLA
  assert.equal(F.citation(book, "MLA"), "(Smith)");
  assert.equal(F.citation(book, "MLA", 1, { page: "15" }), "(Smith 15)");
  assert.equal(F.citation(book, "MLA", 1, { hideAuthor: true }), "()");
  assert.equal(F.citation(book, "MLA", 1, { hideYear: true }), "(Smith)", "MLA has no year in the citation");
  assert.equal(F.citation(titleOnly, "MLA", 1, { hideTitle: true, page: "7" }), "(7)");
  // Chicago
  assert.equal(F.citation(book, "Chicago"), "(Smith 2020)");
  assert.equal(F.citation(book, "Chicago", 1, { page: "15" }), "(Smith 2020, 15)");
  assert.equal(F.citation(book, "Chicago", 1, { hideAuthor: true }), "(2020)");
  assert.equal(F.citation(book, "Chicago", 1, { hideYear: true }), "(Smith)");
  assert.equal(F.citation(book, "Chicago", 1, { hideAuthor: true, hideYear: true, page: "15" }), "(15)");
  assert.equal(F.citation(titleOnly, "Chicago", 1, { hideTitle: true }), "(2024)");
  // IEEE
  assert.equal(F.citation(book, "IEEE", 1), "[1]");
  assert.equal(F.citation(book, "IEEE", 1, { page: "15" }), "[1, p. 15]");
  assert.equal(F.citation(book, "IEEE", 2, { page: "15-20" }), "[2, pp. 15-20]");
  assert.equal(F.citation(book, "IEEE", 1, { hideAuthor: true, hideYear: true, hideTitle: true }), "[1]");
  assert.equal(plain(F.entry(book, "APA")), "Smith, J. (2020). Deep Work. Hanbit.");
});

test("원본 관리자 정렬 기준: 작성자·제목·인용 태그 이름·연도 and search of the list", () => {
  assert.deepEqual(M.SORT_KEYS.map((k) => k.label), ["작성자", "제목", "인용 태그 이름", "연도"]);
  const s1 = { tag: "Zzz", type: "Book", authors: [person("Ahn", "A")], fields: { Title: "Gamma", Year: "2020" } };
  const s2 = { tag: "Aaa", type: "Book", authors: [person("Choi", "C")], fields: { Title: "Beta", Year: "2021" } };
  const s3 = { tag: "Mmm", type: "Book", authors: [person("Bae", "B")], fields: { Title: "Alpha", Year: "2019" } };
  const tags = (list) => list.map((s) => s.tag);
  assert.deepEqual(tags(M.sortSources([s1, s2, s3], "author")), ["Zzz", "Mmm", "Aaa"]);
  assert.deepEqual(tags(M.sortSources([s1, s2, s3], "title")), ["Mmm", "Aaa", "Zzz"]);
  assert.deepEqual(tags(M.sortSources([s1, s2, s3], "tag")), ["Aaa", "Mmm", "Zzz"]);
  assert.deepEqual(tags(M.sortSources([s1, s2, s3], "year")), ["Mmm", "Zzz", "Aaa"]);
  assert.deepEqual(tags(M.sortSources([s1, s2, s3], "nope")), ["Zzz", "Mmm", "Aaa"], "an unknown key sorts by author");
  assert.deepEqual(tags(M.listSources([s1, s2, s3], { sort: "author", query: "gam" })), ["Zzz"]);
  assert.deepEqual(tags(M.listSources([s1, s2, s3], { sort: "author", query: "aaa" })), ["Aaa"], "the tag is searched");
  assert.deepEqual(tags(M.listSources([s1, s2, s3], { sort: "author", query: "2021" })), ["Aaa"], "the year is searched");
  assert.deepEqual(tags(M.listSources([s1, s2, s3], { sort: "author", query: "bae" })), ["Mmm"], "the author is searched");
  assert.deepEqual(M.listSources([s1, s2, s3], { sort: "author", query: "없는말" }), []);
  assert.equal(M.labelOf(s1), "Ahn, A, 2020, Gamma");
});

// ---- the word processor window

const saved = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
const annotations = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
const byId = (h, id) => h.document.getElementById(id);
const click = async (h, id) => {
  h.userClick(byId(h, id));
  await flushAsyncTurns(8);
};
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const select = async (h, range) => {
  h.selection.addRange(range);
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
};
const caretAt = async (h, node, offset) => select(h, rangeOf(node, offset, node, offset));
const fields = (h) => Array.from(h.editor.querySelectorAll('[data-eo-field-code^="CITATION"]'));
const setValue = (h, id, value) => {
  const el = byId(h, id);
  el.value = value;
  el.dispatchEvent({ type: "input", target: el, bubbles: true });
};
const change = (h, id, value) => {
  const el = byId(h, id);
  el.value = value;
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};
const source = (tag, last, year, title) => ({ tag, type: "Book", authors: last ? [person(last, "J")] : [], fields: { Title: title, Year: year } });
const docWith = (sources, style = "APA") => JSON.stringify({ bibliography: { style, sources } });

async function fillSource(h, { type = "Book", authors, tag = "", values }) {
  byId(h, "doc-src-type").value = type;
  byId(h, "doc-src-type").dispatchEvent({ type: "change", target: byId(h, "doc-src-type"), bubbles: true });
  byId(h, "doc-src-authors").value = authors;
  byId(h, "doc-src-tag").value = tag;
  for (const [name, value] of Object.entries(values)) {
    const input = byId(h, "doc-src-f-" + name);
    if (input) input.value = value;
  }
  await click(h, "btn-doc-src-ok");
}

test("새 자리 표시자 추가 inserts a CITATION placeholder, and the source made with its tag fills it", async () => {
  const h = await createRunHarness([p("본문입니다")], { localStorage: memoryStorage() });
  assert.equal(studioItem(h.document, "cite-placeholder").querySelector(".md-label").textContent, "새 자리 표시자 추가…");
  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "cite-placeholder");
  assert.equal(byId(h, "doc-placeholder-dialog").open, true);
  assert.equal(byId(h, "doc-placeholder-heading").textContent, "새 자리 표시자 추가");
  assert.equal(h.document.querySelector('#doc-placeholder-dialog label[for="doc-placeholder-name"]').textContent, "자리 표시자 이름(P)");
  await click(h, "btn-doc-placeholder-ok");
  assert.equal(byId(h, "doc-placeholder-status").textContent, "자리 표시자 이름을 입력하세요");
  assert.equal(byId(h, "doc-placeholder-dialog").open, true);
  byId(h, "doc-placeholder-name").value = "a b";
  await click(h, "btn-doc-placeholder-ok");
  assert.match(byId(h, "doc-placeholder-status").textContent, /자리 표시자 이름은/);
  assert.equal(fields(h).length, 0);
  byId(h, "doc-placeholder-name").value = "Web24";
  await click(h, "btn-doc-placeholder-ok");
  assert.equal(byId(h, "doc-placeholder-dialog").open, false);
  assert.equal(fields(h).length, 1);
  assert.equal(fields(h)[0].dataset.eoFieldCode, "CITATION Web24 \\l 1042");
  assert.equal(saved(h)[0].runs.find((r) => r.fieldCode)?.fieldCode, "CITATION Web24 \\l 1042");
  assert.equal(annotations(h).bibliography, undefined, "a placeholder alone is no source of the document");

  // The same tag made in the 원본 관리자 becomes the source of the placeholder citation.
  await run(h, "cite-manage");
  await click(h, "btn-doc-sources-new");
  await fillSource(h, { authors: "Smith, John", tag: "Web24", values: { Title: "Web Page", Year: "2024" } });
  assert.equal(byId(h, "doc-source-dialog").open, false);
  assert.equal(fields(h)[0].dataset.eoFieldCode, "CITATION Web24 \\l 1042");
  assert.equal(fields(h)[0].textContent, "(Smith, 2024)");
  assert.deepEqual(annotations(h).bibliography.sources.map((s) => s.tag), ["Web24"]);

  // A placeholder may not take the name of a source already in the list.
  byId(h, "doc-sources-dialog").querySelector("[data-dialog-close]").click();
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-sources-dialog").open, false);
  await caretAt(h, h.blocks[0].firstChild, 1);
  await run(h, "cite-placeholder");
  byId(h, "doc-placeholder-name").value = "Web24";
  await click(h, "btn-doc-placeholder-ok");
  assert.equal(byId(h, "doc-placeholder-status").textContent, "이미 있는 자리 표시자 이름입니다");
});

test("인용 편집: clicking a citation shows 인용 편집, and 쪽 번호·숨기기 are written to the field and the save", async () => {
  const h = await createRunHarness([p("본문입니다")], { localStorage: memoryStorage() });
  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "insert-citation");
  await click(h, "btn-doc-cite-new");
  await fillSource(h, { authors: "Smith, John", values: { Title: "Deep Work", Year: "2020" } });
  const field = fields(h)[0];
  assert.equal(field.textContent, "(Smith, 2020)");
  assert.equal(byId(h, "doc-cite-edit-fab").hidden, true);

  h.userClick(field);
  await flushAsyncTurns(6);
  const fab = byId(h, "doc-cite-edit-fab");
  assert.equal(fab.hidden, false);
  assert.equal(fab.textContent, "인용 편집");
  await click(h, "doc-cite-edit-fab");
  const dialog = byId(h, "doc-cite-edit-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-cite-edit-heading").textContent, "인용 편집");
  assert.equal(h.document.querySelector('#doc-cite-edit-dialog label[for="doc-cite-edit-page"]').textContent, "쪽 번호(P)");
  assert.equal(byId(h, "doc-cite-edit-hides-label").textContent, "숨기기");
  assert.deepEqual(
    Array.from(byId(h, "doc-cite-edit-dialog").querySelectorAll(".dialog-checkbox"), (label) => label.textContent.trim()),
    ["저자", "연도", "제목"]
  );
  assert.equal(byId(h, "doc-cite-edit-page").value, "");
  assert.equal(byId(h, "doc-cite-edit-author").checked, false);

  // A page number that is not one keeps the dialog open.
  byId(h, "doc-cite-edit-page").value = "1 2";
  await click(h, "btn-doc-cite-edit-ok");
  assert.equal(dialog.open, true);
  assert.match(byId(h, "doc-cite-edit-status").textContent, /쪽 번호는/);
  assert.equal(field.dataset.eoFieldCode, "CITATION Smi20 \\l 1042");

  byId(h, "doc-cite-edit-page").value = "15";
  byId(h, "doc-cite-edit-author").checked = true;
  await click(h, "btn-doc-cite-edit-ok");
  assert.equal(dialog.open, false);
  assert.equal(field.dataset.eoFieldCode, "CITATION Smi20 \\l 1042 \\p 15 \\s");
  assert.equal(field.textContent, "(2020, p. 15)");
  const run0 = saved(h)[0].runs.find((r) => r.fieldCode);
  assert.equal(run0.fieldCode, "CITATION Smi20 \\l 1042 \\p 15 \\s");
  assert.equal(run0.text, "(2020, p. 15)");
  const notes = annotations(h);
  assert.deepEqual(notes.bibliography.sources.map((s) => s.tag), ["Smi20"]);

  // The dialog opens with the switches of the field and changes them again.
  h.userClick(field);
  await flushAsyncTurns(6);
  await click(h, "doc-cite-edit-fab");
  assert.equal(byId(h, "doc-cite-edit-page").value, "15");
  assert.equal(byId(h, "doc-cite-edit-author").checked, true);
  byId(h, "doc-cite-edit-page").value = "20";
  byId(h, "doc-cite-edit-author").checked = false;
  byId(h, "doc-cite-edit-year").checked = true;
  byId(h, "doc-cite-edit-title").checked = true;
  await click(h, "btn-doc-cite-edit-ok");
  assert.equal(field.dataset.eoFieldCode, "CITATION Smi20 \\l 1042 \\p 20 \\t \\y");
  assert.equal(field.textContent, "(Smith, p. 20)");

  // The context menu of the citation has 인용 편집… with the same dialog.
  field.dispatchEvent({ type: "contextmenu", target: field, clientX: 40, clientY: 40, bubbles: true, cancelable: true });
  await flushAsyncTurns(6);
  const menu = byId(h, "doc-context-menu");
  assert.equal(menu.hidden, false);
  const editItem = Array.from(menu.querySelectorAll(".md-item")).find((el) => el.querySelector(".md-label")?.textContent === "인용 편집…");
  assert.ok(editItem, "the citation's context menu item");
  h.userClick(editItem);
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-cite-edit-dialog").open, true);
  assert.equal(byId(h, "doc-cite-edit-page").value, "20");
  h.userClick(byId(h, "doc-cite-edit-dialog").querySelector("[data-dialog-close]"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-cite-edit-dialog").open, false);

  // What the save keeps opens as the same editor: the switches come back and the citation shows the same text.
  const meta = h.editor.dataset.eoWordMeta;
  const savedCode = saved(h)[0].runs.find((r) => r.fieldCode).fieldCode;
  const model = h.host.__CONSORSOFFICE_DOC_WORD_MODEL__;
  assert.equal(model.isFieldCode(savedCode), true);
  const reopened = await createRunHarness([p("가")], { localStorage: memoryStorage() });
  reopened.editor.dataset.eoWordMeta = meta;
  const restored = reopened.document.createElement("span");
  restored.className = "eo-field-code";
  restored.dataset.eoFieldCode = savedCode;
  restored.textContent = "";
  reopened.blocks[0].appendChild(restored);
  reopened.host.__CONSORSOFFICE_DOC_CITE__.refresh(reopened.editor);
  assert.equal(restored.textContent, "(Smith, p. 20)");
  assert.deepEqual(annotations(reopened).bibliography, notes.bibliography);

  // A citation with a title citation hides its title.
  const h2 = await createRunHarness([p("본문")], { localStorage: memoryStorage() });
  h2.editor.dataset.eoWordMeta = docWith([{ tag: "Web24", type: "InternetSite", authors: [], fields: { Title: "Web Page", Year: "2024" } }]);
  await caretAt(h2, h2.blocks[0].firstChild, 1);
  await run(h2, "insert-citation");
  await click(h2, "doc-cite-list");
  const web = byId(h2, "doc-cite-list").children[0];
  web.dispatchEvent({ type: "click", target: web, bubbles: true });
  await click(h2, "btn-doc-cite-ok");
  const webField = fields(h2)[0];
  assert.equal(webField.textContent, "(“Web Page”, 2024)");
  h2.userClick(webField);
  await flushAsyncTurns(6);
  await click(h2, "doc-cite-edit-fab");
  byId(h2, "doc-cite-edit-title").checked = true;
  await click(h2, "btn-doc-cite-edit-ok");
  assert.equal(webField.dataset.eoFieldCode, "CITATION Web24 \\l 1042 \\t");
  assert.equal(webField.textContent, "(2024)");
});

test("원본 관리자: 마스터 목록·현재 목록, 복사, 검색, 정렬 and editing keeps the switches of its citations", async () => {
  const s1 = source("Zzz", "Ahn", "2020", "Gamma");
  const s2 = source("Aaa", "Choi", "2021", "Beta");
  const s3 = source("Mmm", "Bae", "2019", "Alpha");
  const masterOnly = source("Bro", "Brown", "2018", "Master Only");
  const storage = memoryStorage({ "consorsoffice.doc-cite.master-list.v1": JSON.stringify({ sources: [s1, s2, s3, masterOnly] }) });
  const h = await createRunHarness([p("본문입니다")], { localStorage: storage });
  h.editor.dataset.eoWordMeta = docWith([s1, s2, s3]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "insert-citation");
  const rows = Array.from(byId(h, "doc-cite-list").children);
  assert.deepEqual(rows.map((row) => row.textContent), ["Ahn, J, 2020, Gamma", "Bae, J, 2019, Alpha", "Choi, J, 2021, Beta"]);
  rows[0].dispatchEvent({ type: "click", target: rows[0], bubbles: true });
  await click(h, "btn-doc-cite-ok");
  const field = fields(h)[0];
  assert.equal(field.dataset.eoFieldCode, "CITATION Zzz \\l 1042");
  await run(h, "cite-manage");
  const items = () => Array.from(byId(h, "doc-sources-list").children).map((li) => li.textContent);
  const list = byId(h, "doc-sources-list");
  assert.equal(byId(h, "doc-sources-tab-current").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "doc-sources-tab-master").getAttribute("aria-selected"), "false");
  assert.equal(list.getAttribute("aria-label"), "현재 목록");
  assert.equal(h.document.querySelector('#doc-sources-dialog label[for="doc-sources-search"]').textContent, "검색");
  assert.equal(h.document.querySelector('#doc-sources-dialog label[for="doc-sources-sort"]').textContent, "정렬 기준");
  assert.deepEqual(Array.from(byId(h, "doc-sources-sort").querySelectorAll("option"), (o) => o.textContent), ["작성자", "제목", "인용 태그 이름", "연도"]);
  assert.deepEqual(items(), ["Ahn, J, 2020, Gamma", "Bae, J, 2019, Alpha", "Choi, J, 2021, Beta"]);
  change(h, "doc-sources-sort", "title");
  assert.deepEqual(items(), ["Bae, J, 2019, Alpha", "Choi, J, 2021, Beta", "Ahn, J, 2020, Gamma"]);
  change(h, "doc-sources-sort", "tag");
  assert.deepEqual(items(), ["Choi, J, 2021, Beta", "Bae, J, 2019, Alpha", "Ahn, J, 2020, Gamma"]);
  change(h, "doc-sources-sort", "year");
  assert.deepEqual(items(), ["Bae, J, 2019, Alpha", "Ahn, J, 2020, Gamma", "Choi, J, 2021, Beta"]);
  change(h, "doc-sources-sort", "author");
  setValue(h, "doc-sources-search", "Gam");
  assert.deepEqual(items(), ["Ahn, J, 2020, Gamma"]);
  setValue(h, "doc-sources-search", "Zzz");
  assert.deepEqual(items(), ["Ahn, J, 2020, Gamma"], "the tag is found by the search");
  setValue(h, "doc-sources-search", "없는말");
  assert.deepEqual(items(), []);
  setValue(h, "doc-sources-search", "");
  assert.equal(items().length, 3);

  // The 마스터 목록 holds its own sources; 복사 adds the picked one to the 현재 목록 and its document.
  await click(h, "doc-sources-tab-master");
  assert.equal(byId(h, "doc-sources-tab-master").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "doc-sources-tab-current").getAttribute("aria-selected"), "false");
  assert.equal(list.getAttribute("aria-label"), "마스터 목록");
  assert.equal(byId(h, "btn-doc-sources-copy").disabled, true);
  assert.deepEqual(items(), ["Ahn, J, 2020, Gamma", "Bae, J, 2019, Alpha", "Brown, J, 2018, Master Only", "Choi, J, 2021, Beta"]);
  const byLabel = (text) => Array.from(byId(h, "doc-sources-list").children).find((li) => li.textContent === text);
  byLabel("Brown, J, 2018, Master Only").dispatchEvent({ type: "click", target: byLabel("Brown, J, 2018, Master Only"), bubbles: true });
  assert.equal(byId(h, "btn-doc-sources-copy").disabled, false);
  await click(h, "btn-doc-sources-copy");
  assert.equal(byId(h, "doc-sources-status").textContent, "현재 목록에 복사했습니다");
  assert.equal(byId(h, "doc-sources-tab-current").getAttribute("aria-selected"), "true");
  assert.ok(items().includes("Brown, J, 2018, Master Only"));
  assert.deepEqual(annotations(h).bibliography.sources.map((s) => s.tag).sort((a, b) => a.localeCompare(b)), ["Aaa", "Bro", "Mmm", "Zzz"]);
  // Copying a source whose tag is already in the 현재 목록 says so.
  await click(h, "doc-sources-tab-master");
  byLabel("Choi, J, 2021, Beta").dispatchEvent({ type: "click", target: byLabel("Choi, J, 2021, Beta"), bubbles: true });
  await click(h, "btn-doc-sources-copy");
  assert.equal(byId(h, "doc-sources-status").textContent, "이미 현재 목록에 있는 태그 이름입니다");
  assert.equal(annotations(h).bibliography.sources.length, 4);

  // Editing the citation source in the 현재 목록 keeps the switches of its citations and renames it in both lists.
  await click(h, "doc-sources-tab-current");
  change(h, "doc-sources-sort", "author");
  setValue(h, "doc-sources-search", "Zzz");
  const pick = () => {
    const li = byId(h, "doc-sources-list").children[0];
    li.dispatchEvent({ type: "click", target: li, bubbles: true });
  };
  pick();
  // Put a page and a hide on the citation first through the edit dialog.
  setValue(h, "doc-sources-search", "");
  byId(h, "doc-sources-dialog").querySelector("[data-dialog-close]").click();
  await flushAsyncTurns(6);
  h.userClick(field);
  await flushAsyncTurns(6);
  await click(h, "doc-cite-edit-fab");
  byId(h, "doc-cite-edit-page").value = "12";
  byId(h, "doc-cite-edit-author").checked = true;
  await click(h, "btn-doc-cite-edit-ok");
  assert.equal(field.dataset.eoFieldCode, "CITATION Zzz \\l 1042 \\p 12 \\s");
  await run(h, "cite-manage");
  setValue(h, "doc-sources-search", "Zzz");
  pick();
  await click(h, "btn-doc-sources-edit");
  assert.equal(byId(h, "doc-src-tag").value, "Zzz");
  byId(h, "doc-src-tag").value = "Zzz2";
  await click(h, "btn-doc-src-ok");
  assert.equal(field.dataset.eoFieldCode, "CITATION Zzz2 \\l 1042 \\p 12 \\s");
  assert.equal(field.textContent, "(2020, p. 12)");
  const stored = JSON.parse(storage.getItem("consorsoffice.doc-cite.master-list.v1"));
  assert.ok(stored.sources.some((s) => s.tag === "Zzz2"), "the master list follows the renamed source");
  assert.ok(!stored.sources.some((s) => s.tag === "Zzz"));

  // A new source made in the 관리자 goes into both lists.
  setValue(h, "doc-sources-search", "");
  await click(h, "btn-doc-sources-new");
  await fillSource(h, { authors: "New, Source", tag: "New21", values: { Title: "Fresh", Year: "2021" } });
  assert.ok(items().some((text) => text.startsWith("New, Source")));
  assert.ok(JSON.parse(storage.getItem("consorsoffice.doc-cite.master-list.v1")).sources.some((s) => s.tag === "New21"));
  assert.ok(annotations(h).bibliography.sources.some((s) => s.tag === "New21"));

  // Removing a source of the 현재 목록 leaves it in the 마스터 목록, and the other way round.
  setValue(h, "doc-sources-search", "Zzz2");
  pick();
  await click(h, "btn-doc-sources-delete");
  assert.ok(!annotations(h).bibliography.sources.some((s) => s.tag === "Zzz2"));
  assert.equal(field.textContent, "오류! 원본을 찾을 수 없습니다.");
  assert.ok(JSON.parse(storage.getItem("consorsoffice.doc-cite.master-list.v1")).sources.some((s) => s.tag === "Zzz2"));
  setValue(h, "doc-sources-search", "");
  await click(h, "doc-sources-tab-master");
  const masterItem = Array.from(byId(h, "doc-sources-list").children).find((li) => li.textContent.startsWith("Brown"));
  masterItem.dispatchEvent({ type: "click", target: masterItem, bubbles: true });
  await click(h, "btn-doc-sources-delete");
  assert.ok(!JSON.parse(storage.getItem("consorsoffice.doc-cite.master-list.v1")).sources.some((s) => s.tag === "Bro"));
  assert.ok(annotations(h).bibliography.sources.some((s) => s.tag === "Bro"), "the source copied to the document stays");
});

test("원본 관리자: editing a current-only source does not add it to the 마스터 목록", async () => {
  const master = source("Mas20", "Master", "2020", "Master Work");
  const current = source("Cur20", "Cur", "2021", "Current Work");
  const storage = memoryStorage({ "consorsoffice.doc-cite.master-list.v1": JSON.stringify({ sources: [master] }) });
  const h = await createRunHarness([p("본문입니다")], { localStorage: storage });
  h.editor.dataset.eoWordMeta = docWith([current]);
  await caretAt(h, h.blocks[0].firstChild, 2);
  await run(h, "cite-manage");
  const list = byId(h, "doc-sources-list");
  list.children[0].dispatchEvent({ type: "click", target: list.children[0], bubbles: true });
  await click(h, "btn-doc-sources-edit");
  byId(h, "doc-src-f-Title").value = "Current Revised";
  await click(h, "btn-doc-src-ok");
  const stored = JSON.parse(storage.getItem("consorsoffice.doc-cite.master-list.v1"));
  assert.deepEqual(stored.sources.map((s) => s.tag), ["Mas20"], "the master list keeps its own sources");
  assert.equal(annotations(h).bibliography.sources[0].fields.Title, "Current Revised");
  await click(h, "doc-sources-tab-master");
  assert.deepEqual(Array.from(byId(h, "doc-sources-list").children, (li) => li.textContent), ["Master, J, 2020, Master Work"]);
});

const pressKey = async (h, el, key) => {
  el.dispatchEvent({ type: "keydown", key, target: el, bubbles: true, cancelable: true });
  await flushAsyncTurns(8);
};

test("키보드: 열기 포커스, 목록 방향키·Home/End·Enter, 탭 방향키 (PD-572)", async () => {
  const s1 = source("Aaa", "Choi", "2021", "Beta");
  const s2 = source("Zzz", "Ahn", "2020", "Gamma");
  const master = source("Bro", "Brown", "2018", "Master Only");
  const storage = memoryStorage({ "consorsoffice.doc-cite.master-list.v1": JSON.stringify({ sources: [s1, s2, master] }) });
  const h = await createRunHarness([p("본문입니다")], { localStorage: storage });
  h.editor.dataset.eoWordMeta = docWith([s1, s2]);
  await caretAt(h, h.blocks[0].firstChild, 2);

  await run(h, "cite-placeholder");
  assert.equal(h.document.activeElement, byId(h, "doc-placeholder-name"), "the name field takes the focus");
  h.userClick(byId(h, "doc-placeholder-dialog").querySelector("[data-dialog-close]"));
  await flushAsyncTurns(6);

  await run(h, "insert-citation");
  const citeList = byId(h, "doc-cite-list");
  assert.equal(h.document.activeElement, citeList, "the citation list takes the focus");
  assert.equal(citeList.getAttribute("tabindex"), "0");
  assert.deepEqual(Array.from(citeList.children, (li) => li.textContent), ["Ahn, J, 2020, Gamma", "Choi, J, 2021, Beta"]);
  await pressKey(h, citeList, "End");
  assert.equal(citeList.children[1].getAttribute("aria-selected"), "true");
  assert.equal(citeList.getAttribute("aria-activedescendant"), "doc-cite-list-opt-1");
  await pressKey(h, citeList, "Home");
  assert.equal(citeList.children[0].getAttribute("aria-selected"), "true");
  await pressKey(h, citeList, "ArrowDown");
  assert.equal(citeList.children[1].getAttribute("aria-selected"), "true");
  await pressKey(h, citeList, "ArrowDown");
  assert.equal(citeList.children[1].getAttribute("aria-selected"), "true", "the end of the list stops");
  await pressKey(h, citeList, "ArrowUp");
  assert.equal(citeList.children[0].getAttribute("aria-selected"), "true");
  await pressKey(h, citeList, "ArrowUp");
  assert.equal(citeList.children[0].getAttribute("aria-selected"), "true", "the start of the list stops");
  await pressKey(h, citeList, "End");
  await pressKey(h, citeList, "Enter");
  assert.equal(byId(h, "doc-cite-dialog").open, false);
  const field = fields(h)[0];
  assert.equal(field.dataset.eoFieldCode, "CITATION Aaa \\l 1042");

  h.userClick(field);
  await flushAsyncTurns(6);
  await click(h, "doc-cite-edit-fab");
  assert.equal(h.document.activeElement, byId(h, "doc-cite-edit-page"), "the page field takes the focus");
  h.userClick(byId(h, "doc-cite-edit-dialog").querySelector("[data-dialog-close]"));
  await flushAsyncTurns(6);

  await run(h, "cite-manage");
  const managerList = byId(h, "doc-sources-list");
  assert.equal(h.document.activeElement, managerList, "the source list takes the focus");
  await pressKey(h, managerList, "End");
  assert.equal(managerList.children[1].getAttribute("aria-selected"), "true");
  assert.equal(managerList.getAttribute("aria-activedescendant"), "doc-sources-list-opt-1");

  const currentTab = byId(h, "doc-sources-tab-current");
  currentTab.focus();
  await pressKey(h, currentTab, "ArrowLeft");
  const masterTab = byId(h, "doc-sources-tab-master");
  assert.equal(masterTab.getAttribute("aria-selected"), "true");
  assert.equal(h.document.activeElement, masterTab);
  assert.equal(managerList.getAttribute("aria-label"), "마스터 목록");
  await pressKey(h, masterTab, "ArrowRight");
  assert.equal(currentTab.getAttribute("aria-selected"), "true");
  assert.equal(h.document.activeElement, currentTab);
  await pressKey(h, currentTab, "Home");
  assert.equal(masterTab.getAttribute("aria-selected"), "true");
  await pressKey(h, masterTab, "End");
  assert.equal(currentTab.getAttribute("aria-selected"), "true");
  await pressKey(h, currentTab, "ArrowLeft");
  assert.equal(masterTab.getAttribute("aria-selected"), "true");

  managerList.focus();
  await pressKey(h, managerList, "Home");
  assert.equal(managerList.children[0].textContent, "Ahn, J, 2020, Gamma");
  await pressKey(h, managerList, "ArrowDown");
  assert.equal(managerList.children[1].getAttribute("aria-selected"), "true");
  assert.equal(managerList.children[1].textContent, "Brown, J, 2018, Master Only");
  await pressKey(h, managerList, "Enter");
  assert.equal(byId(h, "doc-source-dialog").open, true);
  assert.equal(byId(h, "doc-src-tag").value, "Bro");
  assert.equal(h.document.activeElement, byId(h, "doc-src-authors"), "the source form takes the focus");
});
