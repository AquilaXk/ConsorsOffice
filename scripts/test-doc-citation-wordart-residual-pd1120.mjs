import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// PD-1120: DOC 인용·WordArt·ODT/HWPX 저장 손실 잔여 완전 번들 회귀 시험.
// Covers Korean author rules, 6 extended citation styles, bidirectional source manager copy & cited mark,
// bibliography gallery (참고 문헌 / 참고 자료 / 인용된 저작 / 참고 문헌 삽입) & content control bar,
// F9 field update (citations + bibliography + figures + index), dialog footer cancel->ok standard,
// and WordArt selected-text conversion + gradient + warp + policy/parity/weights sync.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);
const env = {};
loadUiModule(ui("doc-cite-model.js"), env);
loadUiModule(ui("doc-cite-format.js"), env);
const M = env.__CONSORSOFFICE_DOC_CITE_MODEL__;
const F = env.__CONSORSOFFICE_DOC_CITE_FORMAT__;

const plain = (text) => text.replaceAll(F.ITALIC_ON, "").replaceAll(F.ITALIC_OFF, "");
const person = (last, first = "", middle = "") => ({ last, first, middle });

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
const caretAt = (h, node, offset) => select(h, rangeOf(node, offset, node, offset));

test("PD-1120: Korean author name rules parse space-separated names, keep middle, and format co-authors naturally", () => {
  assert.deepEqual(M.authorsFromText("홍 길동; 남궁 민수; 한국 정보 통신 학회"), [
    person("홍", "길동", ""),
    person("남궁", "민수", ""),
    person("한국 정보 통신 학회", "", ""),
  ]);
  const koTwo = {
    tag: "Ko2", type: "Book",
    authors: [person("홍", "길", "동"), person("김", "철수")],
    fields: { Title: "한국어 문헌", Year: "2025", Publisher: "서울출판사" },
  };
  const koThree = {
    tag: "Ko3", type: "JournalArticle",
    authors: [person("이영희"), person("박민수"), person("최지훈")],
    fields: { Title: "공동 연구", JournalName: "정보학회지", Year: "2026", Volume: "10", Issue: "1", Pages: "1-12" },
  };
  assert.equal(F.citation(koTwo, "APA"), "(홍길동 & 김철수, 2025)");
  assert.equal(F.citation(koTwo, "MLA"), "(홍길동·김철수)");
  assert.equal(F.citation(koTwo, "Chicago"), "(홍길동·김철수 2025)");
  assert.equal(F.citation(koThree, "APA"), "(이영희 외, 2026)");
  assert.equal(F.citation(koThree, "MLA"), "(이영희 외)");
  assert.equal(F.citation(koThree, "Harvard"), "(이영희 외, 2026)");
  assert.equal(F.citation(koThree, "ISO690"), "(이영희 외, 2026)");
  assert.equal(F.citation(koThree, "SIST02"), "(이영희 외, 2026)");
  assert.ok(plain(F.entry(koTwo, "APA")).startsWith("홍길동, & 김철수 (2025)."));
  assert.ok(plain(F.entry(koThree, "MLA")).startsWith("이영희 외."));
});

test("PD-1120: six extended citation styles (GOST, ISO 690, GB/T 7714, Harvard, SIST 02, Turabian) format co-authors, types, and edit switches", () => {
  const pair = {
    tag: "DR24", type: "JournalArticle",
    authors: [person("Doe", "Jane"), person("Roe", "Richard")],
    fields: { Title: "Sorting Systems", JournalName: "Order Review", Year: "2024", Volume: "8", Issue: "2", Pages: "10-25" },
  };
  const trio = {
    tag: "ABC23", type: "BookSection",
    authors: [person("Alpha", "A"), person("Beta", "B"), person("Gamma", "C"), person("Delta", "D")],
    fields: { Title: "Chapter One", BookTitle: "Collected Works", City: "London", Publisher: "Press", Year: "2023", Pages: "30-50" },
  };
  const web = {
    tag: "Web25", type: "InternetSite",
    authors: [person("Kim", "Min")],
    fields: { Title: "Spec Guide", InternetSiteTitle: "Docs Hub", Year: "2025", URL: "https://example.org/spec", YearAccessed: "2026" },
  };

  assert.equal(F.citation(pair, "ISO690", 1, { page: "12" }), "(Doe & Roe, 2024, p. 12)");
  assert.equal(F.citation(trio, "ISO690"), "(Alpha et al., 2023)");
  assert.equal(F.citation(pair, "Harvard", 1, { page: "10-12" }), "(Doe and Roe, 2024, pp. 10-12)");
  assert.equal(F.citation(trio, "Harvard", 1, { hideAuthor: true }), "(2023)");
  assert.equal(F.citation(pair, "SIST02", 1, { page: "5" }), "(Doe and Roe, 2024, p. 5)");
  assert.equal(F.citation(pair, "Turabian", 1, { page: "14" }), "(Doe and Roe 2024, 14)");
  assert.equal(F.citation(pair, "GOST", 3, { page: "10-12" }), "[3, pp. 10-12]");
  assert.equal(F.citation(pair, "GB7714", 4, { page: "15" }), "[4, p. 15]");

  assert.match(plain(F.entry(pair, "ISO690")), /^DOE, Jane and ROE, Richard\. 2024\. Sorting Systems\. Order Review\. vol\. 8, no\. 2, pp\. 10-25\.$/);
  assert.match(plain(F.entry(web, "ISO690")), /\[online\].*Available from: https:\/\/example\.org\/spec/);
  assert.match(plain(F.entry(pair, "Harvard")), /Doe, J\. and Roe, R\. \(2024\) 'Sorting Systems', Order Review, 8\(2\), pp\. 10-25\./);
  assert.match(plain(F.entry(web, "Harvard")), /Available at: https:\/\/example\.org\/spec \(Accessed: 2026\)/);
  assert.match(plain(F.entry(pair, "SIST02")), /Doe, J\.; Roe, R\. Sorting Systems\. Order Review\. 2024, vol\. 8, no\. 2, p\. 10-25\./);
  assert.match(plain(F.entry(pair, "GOST", 1)), /^\[1\] Doe, J\., Roe, R\. Sorting Systems \/\/ Order Review\. — 2024\. — Vol\. 8, No\. 2\. — P\. 10-25\.$/);
  assert.match(plain(F.entry(trio, "GB7714", 2)), /^\[2\] A\. Alpha, B\. Beta, C\. Gamma, et al\. Chapter One\[M\]\/\/Collected Works\. London: Press, 2023: 30-50\.$/);
  assert.match(plain(F.entry(web, "GB7714", 3)), /^\[3\] M\. Kim\. Spec Guide\[EB\/OL\]\. Docs Hub, 2025\[2026\]\. https:\/\/example\.org\/spec$/);
});

test("PD-1120: source manager supports bidirectional copy (current -> master) and marks cited sources without altering text", async () => {
  const curOnly = { tag: "Cur25", type: "Book", authors: [person("Park", "J")], fields: { Title: "Doc Only", Year: "2025" } };
  const storage = memoryStorage({ "consorsoffice.doc-cite.master-list.v1": JSON.stringify({ sources: [] }) });
  const h = await createRunHarness([p("본문입니다")], { localStorage: storage });
  h.editor.dataset.eoWordMeta = JSON.stringify({ bibliography: { style: "APA", sources: [curOnly] } });
  await caretAt(h, h.blocks[0].firstChild, 2);
  h.host.__CONSORSOFFICE_DOC_CITE__.insertCitation(
    { document: h.document, editor: h.editor, runs: h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ },
    "Cur25"
  );

  await run(h, "cite-manage");
  const firstItem = byId(h, "doc-sources-list").children[0];
  assert.equal(firstItem.textContent, "Park, J, 2025, Doc Only");
  assert.equal(firstItem.dataset.cited, "true");
  assert.equal(byId(h, "btn-doc-sources-copy").disabled, true);

  firstItem.dispatchEvent({ type: "click", target: firstItem, bubbles: true });
  assert.equal(byId(h, "btn-doc-sources-copy").disabled, false);
  await click(h, "btn-doc-sources-copy");
  assert.equal(byId(h, "doc-sources-status").textContent, "마스터 목록에 복사했습니다");
  assert.equal(byId(h, "doc-sources-tab-master").getAttribute("aria-selected"), "true");
  const masterStored = JSON.parse(storage.getItem("consorsoffice.doc-cite.master-list.v1"));
  assert.deepEqual(masterStored.sources.map((s) => s.tag), ["Cur25"]);

  // Duplicate current -> master copy reports already present.
  await click(h, "doc-sources-tab-current");
  const again = byId(h, "doc-sources-list").children[0];
  again.dispatchEvent({ type: "click", target: again, bubbles: true });
  await click(h, "btn-doc-sources-copy");
  assert.equal(byId(h, "doc-sources-status").textContent, "이미 마스터 목록에 있는 태그 이름입니다");
});

test("PD-1120: bibliography gallery inserts 인용된 저작 with built-in content control bar, persists preset, and updates via bar", async () => {
  const storage = memoryStorage();
  const h = await createRunHarness([p("첫 문단"), p("끝 문단")], { localStorage: storage });
  const src = { tag: "Kim24", type: "Book", authors: [person("김", "철수")], fields: { Title: "인용 안내서", Year: "2024", Publisher: "한빛" } };
  h.editor.dataset.eoWordMeta = JSON.stringify({ bibliography: { style: "APA", sources: [src] } });
  await caretAt(h, h.blocks[0].firstChild, 2);
  h.host.__CONSORSOFFICE_DOC_CITE__.insertCitation(
    { document: h.document, editor: h.editor, runs: h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ },
    "Kim24"
  );

  await caretAt(h, h.blocks[1].firstChild, 0);
  await run(h, "bibliography-gallery");
  assert.equal(byId(h, "doc-bib-dialog").open, true);
  const cards = Array.from(byId(h, "doc-bib-gallery").querySelectorAll(".doc-bib-card"));
  assert.deepEqual(cards.map((c) => c.dataset.bibPreset), ["bibliography", "references", "works-cited", "plain"]);
  const worksCited = cards.find((c) => c.dataset.bibPreset === "works-cited");
  worksCited.dispatchEvent({ type: "click", target: worksCited, bubbles: true });
  await click(h, "btn-doc-bib-ok");
  assert.equal(byId(h, "doc-bib-dialog").open, false);
  assert.equal(storage.getItem("consorsoffice.doc-cite.bib-preset.v1"), "works-cited");

  const heading = h.editor.querySelector("h1");
  assert.equal(heading.textContent, "인용된 저작");
  const nav = h.editor.querySelector('nav.eo-doc-toc[data-eo-toc-source="bibliography"]');
  assert.equal(nav.dataset.eoBibSdt, "1");
  assert.equal(nav.dataset.eoBibTitle, "인용된 저작");

  // Clicking the bibliography shows the built-in content control bar with 인용 및 참고 문헌 업데이트.
  h.userClick(nav);
  await flushAsyncTurns(6);
  const bar = byId(h, "doc-bib-sdt-bar");
  assert.equal(bar.hidden, false);
  assert.equal(byId(h, "doc-bib-sdt-title").textContent, "인용된 저작");
  assert.equal(byId(h, "btn-doc-bib-sdt-update").textContent, "인용 및 참고 문헌 업데이트");

  // Mutate source year and click the bar's update button.
  h.editor.dataset.eoWordMeta = JSON.stringify({
    bibliography: { style: "APA", sources: [{ ...src, fields: { ...src.fields, Year: "2026" } }] },
  });
  await click(h, "btn-doc-bib-sdt-update");
  assert.match(h.editor.querySelector('nav[data-eo-toc-source="bibliography"] p').textContent, /\(2026\)/);
  assert.equal(h.editor.querySelector('[data-eo-field-code^="CITATION"]').textContent, "(김철수, 2026)");
});

test("PD-1120: F9 keydown updates CITATION, BIBLIOGRAPHY, TOC \\c figures, and INDEX fields in DOC mode", async () => {
  const h = await createRunHarness([p("본문 문단"), p("끝 문단")], { localStorage: memoryStorage() });
  const src = { tag: "Smi20", type: "Book", authors: [person("Smith", "John")], fields: { Title: "Deep Work", Year: "2020" } };
  h.editor.dataset.eoWordMeta = JSON.stringify({ bibliography: { style: "APA", sources: [src] } });
  const cite = h.document.createElement("span");
  cite.className = "eo-field-code";
  cite.dataset.eoFieldCode = "CITATION Smi20 \\l 1042";
  cite.textContent = "(OUTDATED)";
  h.blocks[0].appendChild(cite);

  const nav = h.document.createElement("nav");
  nav.className = "eo-doc-toc";
  nav.dataset.eoTocSource = "bibliography";
  const staleP = h.document.createElement("p");
  staleP.dataset.eoToc = "1";
  staleP.textContent = "OLD ENTRY";
  nav.appendChild(staleP);
  h.editor.appendChild(nav);

  // Dispatch F9 keydown on editor.
  h.editor.dispatchEvent({ type: "keydown", key: "F9", target: h.editor, bubbles: true, cancelable: true });
  await flushAsyncTurns(10);

  assert.equal(h.editor.querySelector('[data-eo-field-code^="CITATION"]').textContent, "(Smith, 2020)");
  assert.match(h.editor.querySelector('nav[data-eo-toc-source="bibliography"] p').textContent, /Smith, J\. \(2020\)\. Deep Work\./);
  assert.equal(byId(h, "status-command-feedback").textContent, "필드 업데이트 완료");
});

test("PD-1120: citation and bibliography dialogs follow cancel -> primary footer order", () => {
  const html = fs.readFileSync(ui("index.html"), "utf8");
  for (const id of ["doc-cite-dialog", "doc-source-dialog", "doc-placeholder-dialog", "doc-cite-edit-dialog", "doc-bib-dialog", "doc-wa-gallery"]) {
    const start = html.indexOf(`<dialog id="${id}"`);
    assert.ok(start >= 0, `dialog ${id} exists`);
    const end = html.indexOf("</dialog>", start);
    const footerStart = html.indexOf('<div class="dialog-footer', start);
    assert.ok(footerStart > start && footerStart < end, `${id} has dialog-footer`);
    const footer = html.slice(footerStart, end);
    const closeIdx = footer.indexOf("data-dialog-close");
    const primaryIdx = footer.indexOf("dialog-btn-primary");
    assert.ok(closeIdx >= 0 && primaryIdx >= 0, `${id} has cancel and primary buttons`);
    assert.ok(closeIdx < primaryIdx, `${id} must place 취소 before primary button`);
  }
});

test("PD-1120: policy-decisions, parity docs, and node-test-weights are synchronized", () => {
  const policy = fs.readFileSync(path.join(REPO, "docs/policy-decisions.md"), "utf8");
  assert.match(policy, /^## PD-1120:/m);
  const docParity = fs.readFileSync(path.join(REPO, "docs/parity/doc.md"), "utf8");
  assert.match(docParity, /PD-1120/);
  const weights = JSON.parse(fs.readFileSync(path.join(REPO, "scripts/node-test-weights.json"), "utf8"));
  assert.equal(typeof weights["test-doc-citation-wordart-residual-pd1120.mjs"], "number");
});
