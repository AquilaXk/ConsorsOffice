import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { build, createSelection, p, rangeOf } from "./test-support/doc-run-harness.mjs";

// Pages core enhancements (PD-453 · PD-459 · PD-477):
// 1. `.template` save + `나의 템플릿` shell command routing, gallery open/delete, and bounds
// 2. Left sidebar `목차` tab + Format sidebar `목차` tab + `삽입 ▸ 목차 ▸ 섹션` / `다음 항목으로 이동`
// 3. Page thumbnail drag-and-drop & keyboard reordering (one undo step, multi-page span refusal) + per-section background color

async function openPages(blocks = [p("본문 글")]) {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search: "?module=DOC&win=w-pd477" });
  await flushAsyncTurns(10);
  const editor = h.document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
  editor.replaceChildren();
  const built = blocks.map((spec) => build(h.document, editor, spec));
  if (built[0]?.firstChild) {
    selection.addRange(rangeOf(built[0].firstChild, 0, built[0].firstChild, 0));
  }
  await flushAsyncTurns(6);
  return { ...h, editor, blocks: built, selection };
}

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const feedback = (h) => byId(h, "status-command-feedback").textContent;

test("나의 템플릿 routes save/list/read/delete through desktop shell bridge and refuses hostile names or oversized payloads", async () => {
  const h = await openPages();
  const shellStore = new Map();
  let seq = 1;
  h.host.__EASYOFFICE_DESKTOP_BRIDGE__ = {
    isAvailable: () => true,
    userTemplates: {
      save: async (name, format, base64) => {
        const id = String(seq++).padStart(16, "0");
        const rec = { id, name, format, bytes: base64.length, updatedAt: Date.now(), base64 };
        shellStore.set(id, rec);
        return { id, name, format, bytes: rec.bytes, updatedAt: rec.updatedAt };
      },
      list: async () => Array.from(shellStore.values()).map(({ id, name, format, bytes, updatedAt }) => ({ id, name, format, bytes, updatedAt })),
      read: async (id) => {
        const rec = shellStore.get(id);
        if (!rec) throw new Error("missing");
        return { id: rec.id, name: rec.name, format: rec.format, fileName: `${rec.name}.${rec.format}`, base64: rec.base64 };
      },
      remove: async (id) => shellStore.delete(id),
    },
  };

  // Encode mock returning a valid base64 ZIP signature (`PK\x03\x04`).
  h.host.__EASYOFFICE_ENCODE_TEMPLATE__ = async (ext, name) => ({
    ok: true,
    base64: Buffer.from("PK\x03\x04mock-template-" + name).toString("base64"),
    fileName: name + "." + ext,
  });

  await run(h, "pages-template-save");
  assert.equal(byId(h, "pages-template-dialog").open, true);

  // Hostile names fail closed before encoding.
  for (const bad of ["../escape", "CON", "a/b", "bad\u0000name", "dot."]) {
    byId(h, "pages-template-name").value = bad;
    h.userClick(byId(h, "btn-pages-template-add"));
    await flushAsyncTurns(4);
    assert.equal(shellStore.size, 0, "hostile name rejected: " + JSON.stringify(bad));
    assert.ok(byId(h, "pages-template-status").textContent.length > 0);
  }

  // Valid save stores via shell bridge.
  byId(h, "pages-template-name").value = "분기 보고서";
  h.userClick(byId(h, "btn-pages-template-add"));
  await flushAsyncTurns(8);
  assert.equal(shellStore.size, 1);
  assert.equal(byId(h, "pages-template-dialog").open, false);
  assert.match(feedback(h), /나의 템플릿에 추가됨: 분기 보고서/);

  // Oversized payload fails closed at client store ceiling before IPC.
  const store = h.host.__EASYOFFICE_USER_TEMPLATE_STORE__;
  const tooBigB64 = "A".repeat(14_000_000);
  await assert.rejects(() => store.save("큰 템플릿", "template", tooBigB64), /10 MiB/);
  await assert.rejects(() => store.read("not-hex"), /식별자/);

  // Gallery (`템플릿 선택 화면`) lists `나의 템플릿` and deletes via shell bridge.
  await run(h, "doc-template-new");
  await flushAsyncTurns(10);
  assert.equal(byId(h, "doc-template-dialog").open, true);
  assert.equal(byId(h, "doc-template-title").textContent, "템플릿 선택 화면");
  const myCard = h.document.querySelector('[data-template-id^="user:"]');
  assert.ok(myCard, "나의 템플릿 card rendered in gallery");
  h.userClick(myCard);
  await flushAsyncTurns(4);
  const delBtn = byId(h, "btn-doc-template-delete");
  assert.equal(delBtn.hidden, false);
  h.userClick(delBtn);
  await flushAsyncTurns(8);
  assert.equal(shellStore.size, 0, "delete removed template from shell store");
});

test("삽입 ▸ 목차 ▸ 섹션 scopes headings to the caret section and sidebar 목차 tab jumps & updates", async () => {
  const h = await openPages();
  const h1a = h.document.createElement("h1");
  h1a.textContent = "1장 도입";
  const p1 = h.document.createElement("p");
  p1.textContent = "첫 섹션 끝";
  p1.dataset.eoSectionBreak = "nextPage";
  const h1b = h.document.createElement("h1");
  h1b.textContent = "2장 본론";
  const h2b = h.document.createElement("h2");
  h2b.textContent = "2.1 세부";
  const p2 = h.document.createElement("p");
  p2.textContent = "둘째 섹션 문단";
  h.editor.replaceChildren(h1a, p1, h1b, h2b, p2);
  h.selection.addRange(rangeOf(p2.firstChild, 0, p2.firstChild, 0));

  // Insert section-scoped TOC while caret is in section 1 (after p1 section break).
  await run(h, "pages-toc-section");
  const toc = h.editor.querySelector("nav.eo-doc-toc");
  assert.ok(toc, "section TOC inserted");
  assert.equal(toc.dataset.tocScope, "section");
  const tocText = toc.textContent;
  assert.ok(!tocText.includes("1장 도입"), "section 0 heading excluded from section 1 TOC");
  assert.ok(tocText.includes("2장 본론"), "section 1 H1 included");
  assert.ok(tocText.includes("2.1 세부"), "section 1 H2 included");

  // Open left sidebar 목차 tab via `보기 ▸ 목차 보기`.
  await run(h, "view-pages-toc");
  assert.equal(byId(h, "pages-thumbs").hidden, false);
  assert.equal(byId(h, "pages-left-pane-toc").hidden, false);
  assert.equal(byId(h, "pages-left-pane-thumbs").hidden, true);
  const tocItems = [...byId(h, "pages-toc-list").querySelectorAll(".pages-toc-item")];
  assert.equal(tocItems.length, 3, "sidebar TOC shows all 3 headings");

  // Toggle edit mode and uncheck H2; sidebar list reflects filter.
  h.userClick(byId(h, "btn-pages-toc-edit"));
  assert.equal(byId(h, "pages-toc-edit-levels").hidden, false);
  const lv2 = byId(h, "pages-toc-sb-h2");
  lv2.checked = false;
  lv2.dispatchEvent({ type: "change" });
  await flushAsyncTurns(4);
  const filteredItems = [...byId(h, "pages-toc-list").querySelectorAll(".pages-toc-item")];
  assert.equal(filteredItems.length, 2, "H2 hidden after unchecking level 2");

  // Change Format sidebar `목차` scope to `document`.
  const scopeSel = byId(h, "pages-toc-scope");
  scopeSel.value = "document";
  scopeSel.dispatchEvent({ type: "change" });
  await flushAsyncTurns(6);
  const updatedToc = h.editor.querySelector("nav.eo-doc-toc");
  assert.equal(h.host.__EASYOFFICE_DOC_TOC__.optionsOf(updatedToc).scope, "document");
  assert.ok(updatedToc.textContent.includes("1장 도입"), "document scope includes section 0 heading");
});

test("페이지 썸네일 reorders pages in one undo step, refuses multi-page spanning blocks, and shows section background color", async () => {
  const h = await openPages();
  const p1 = h.document.createElement("p");
  p1.textContent = "첫째 쪽";
  p1.dataset.eoSectionBreak = "nextPage";
  const p2 = h.document.createElement("p");
  p2.textContent = "둘째 쪽";
  const p3 = h.document.createElement("p");
  p3.textContent = "셋째 쪽";
  h.editor.replaceChildren(p1, p2, p3);
  h.selection.addRange(rangeOf(p2.firstChild, 0, p2.firstChild, 0));

  // Set section 1 background color through the Document sidebar control.
  const secBg = byId(h, "pages-doc-section-bg");
  secBg.value = "#d9edf7";
  secBg.dispatchEvent({ type: "change" });
  await flushAsyncTurns(4);
  const meta = h.host.__EASYOFFICE_SAVE_DOC_META__.readWordMeta(h.editor.dataset.eoWordMeta);
  assert.equal(meta.sectionSetups?.[1]?.backgroundColor, "D9EDF7");

  // Stub print preview & page layout for 3 pages.
  const makePageNode = (txt) => {
    const d = h.document.createElement("div");
    d.className = "eo-print-page eo-print-doc-page";
    d.textContent = txt;
    return d;
  };
  h.host.__EASYOFFICE_OFFICE_PRINT__.buildPreview = async () => ({
    pages: [makePageNode("첫째 쪽"), makePageNode("둘째 쪽"), makePageNode("셋째 쪽")],
    pageSizesMm: Array.from({ length: 3 }, () => ({ width: 210, height: 297 })),
    paperMm: { width: 210, height: 297 },
  });
  let currentEntries = [
    { el: p1, page: 1, endPage: 1 },
    { el: p2, page: 2, endPage: 2 },
    { el: p3, page: 3, endPage: 3 },
  ];
  Object.assign(h.host.__EASYOFFICE_DOC_PAGES__, {
    pageCount: () => 3,
    currentPage: () => 2,
    blockPages: () => currentEntries,
    layoutNow: () => {},
  });

  await run(h, "view-page-thumbnails");
  const cards = [...byId(h, "pages-thumbs-list").children];
  assert.equal(cards.length, 3);
  assert.equal(cards[1].dataset.section, "1");
  assert.equal(cards[1].dataset.sectionBg, "D9EDF7");

  // Move page 3 before page 1 via reorderPageBlocks (same path as drag-drop / Alt+ArrowUp).
  const thumbsApi = h.host.__EASYOFFICE_PAGES_THUMBS__;
  const moved = thumbsApi.reorderPageBlocks(h.editor, h.host.__EASYOFFICE_DOC_PAGES__, h.host.__EASYOFFICE_DOC_RUNS_CONTROLLER__, 3, 1);
  assert.equal(moved.ok, true);
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["셋째 쪽", "첫째 쪽", "둘째 쪽"]);

  // Single undo restores the original page order.
  h.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(16);
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["첫째 쪽", "둘째 쪽", "셋째 쪽"]);

  // Fail-closed refusal when a block on the moved page or destination page spans multiple pages.
  const [live1, live2, live3] = [...h.editor.children];
  currentEntries = [
    { el: live1, page: 1, endPage: 2 },
    { el: live2, page: 2, endPage: 2 },
    { el: live3, page: 3, endPage: 3 },
  ];
  const refused = thumbsApi.reorderPageBlocks(h.editor, h.host.__EASYOFFICE_DOC_PAGES__, h.host.__EASYOFFICE_DOC_RUNS_CONTROLLER__, 1, 3);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /여러 쪽에 걸친/);
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["첫째 쪽", "둘째 쪽", "셋째 쪽"]);
  const refusedDest = thumbsApi.reorderPageBlocks(h.editor, h.host.__EASYOFFICE_DOC_PAGES__, h.host.__EASYOFFICE_DOC_RUNS_CONTROLLER__, 3, 1);
  assert.equal(refusedDest.ok, false);
  assert.match(refusedDest.error, /여러 쪽에 걸친/);
});

test("PD-477 regression: page reorder preserves explicit page breaks across page 1 boundary, and multiple section TOCs keep distinct anchors", async () => {
  const h = await openPages();
  const a = h.document.createElement("p");
  a.textContent = "1쪽";
  const b = h.document.createElement("p");
  b.textContent = "2쪽";
  b.dataset.eoBreak = "page";
  const c = h.document.createElement("p");
  c.textContent = "3쪽";
  c.dataset.eoBreak = "page";
  h.editor.replaceChildren(a, b, c);
  const layout = {
    blockPages: () => [...h.editor.children].map((el, i) => ({ el, page: i + 1, endPage: i + 1 })),
    layoutNow: () => {},
  };
  const thumbsApi = h.host.__EASYOFFICE_PAGES_THUMBS__;
  const runs = h.host.__EASYOFFICE_DOC_RUNS_CONTROLLER__;

  // Move page 2 to page 1: page 2 drops leading page break, old page 1 gains page break.
  assert.equal(thumbsApi.reorderPageBlocks(h.editor, layout, runs, 2, 1).ok, true);
  assert.deepEqual([...h.editor.children].map((el) => [el.textContent, el.dataset.eoBreak || ""]), [
    ["2쪽", ""],
    ["1쪽", "page"],
    ["3쪽", "page"],
  ]);

  // Move page 1 ("2쪽") to page 3: old page 2 ("1쪽") becomes page 1 (no break), moved "2쪽" gains page break.
  assert.equal(thumbsApi.reorderPageBlocks(h.editor, layout, runs, 1, 3).ok, true);
  assert.deepEqual([...h.editor.children].map((el) => [el.textContent, el.dataset.eoBreak || ""]), [
    ["1쪽", ""],
    ["3쪽", "page"],
    ["2쪽", "page"],
  ]);

  // Section TOC includes a heading carrying `data-eo-section-break`, and two section TOCs keep non-colliding IDs.
  const s1h = h.document.createElement("h1");
  s1h.textContent = "1구역 끝 제목";
  s1h.dataset.eoSectionBreak = "nextPage";
  const s2h = h.document.createElement("h1");
  s2h.textContent = "2구역 제목";
  const s2p = h.document.createElement("p");
  s2p.textContent = "2구역 본문";
  h.editor.replaceChildren(s1h, s2h, s2p);

  const tocApi = h.host.__EASYOFFICE_DOC_TOC__;
  const r1 = tocApi.applyToc(h.editor, 3, rangeOf(s1h.firstChild, 0, s1h.firstChild, 0), { scope: "section", replaceExisting: false });
  assert.equal(r1.changed, true);
  assert.equal(r1.count, 1, "heading carrying data-eo-section-break belongs to its own section");
  const s1Id = s1h.id;
  assert.match(s1Id, /^eo-h-\d+$/);

  const r2 = tocApi.applyToc(h.editor, 3, rangeOf(s2p.firstChild, 0, s2p.firstChild, 0), { scope: "section", replaceExisting: false });
  assert.equal(r2.changed, true);
  assert.equal(r2.count, 1);
  assert.equal(s1h.id, s1Id, "inserting section 2 TOC must not wipe section 1 heading anchor");
  assert.notEqual(s2h.id, s1Id, "section 2 heading gets a distinct anchor ID");
});
