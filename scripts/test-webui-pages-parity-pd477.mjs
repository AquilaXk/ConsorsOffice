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
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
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
  h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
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
  h.host.__CONSORSOFFICE_ENCODE_TEMPLATE__ = async (ext, name) => ({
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
  const store = h.host.__CONSORSOFFICE_USER_TEMPLATE_STORE__;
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
  assert.equal(h.host.__CONSORSOFFICE_DOC_TOC__.optionsOf(updatedToc).scope, "document");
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
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(h.editor.dataset.eoWordMeta);
  assert.equal(meta.sectionSetups?.[1]?.backgroundColor, "D9EDF7");

  // Stub print preview & page layout for 3 pages.
  const makePageNode = (txt) => {
    const d = h.document.createElement("div");
    d.className = "eo-print-page eo-print-doc-page";
    d.textContent = txt;
    return d;
  };
  h.host.__CONSORSOFFICE_OFFICE_PRINT__.buildPreview = async () => ({
    pages: [makePageNode("첫째 쪽"), makePageNode("둘째 쪽"), makePageNode("셋째 쪽")],
    pageSizesMm: Array.from({ length: 3 }, () => ({ width: 210, height: 297 })),
    paperMm: { width: 210, height: 297 },
  });
  let currentEntries = [
    { el: p1, page: 1, endPage: 1 },
    { el: p2, page: 2, endPage: 2 },
    { el: p3, page: 3, endPage: 3 },
  ];
  Object.assign(h.host.__CONSORSOFFICE_DOC_PAGES__, {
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

  // Move page 3 before page 2 (same section 1, no section break crossed) via reorderPageBlocks.
  const thumbsApi = h.host.__CONSORSOFFICE_PAGES_THUMBS__;
  const moved = thumbsApi.reorderPageBlocks(h.editor, h.host.__CONSORSOFFICE_DOC_PAGES__, h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__, 3, 2);
  assert.equal(moved.ok, true);
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["첫째 쪽", "셋째 쪽", "둘째 쪽"]);

  // Single undo restores the original page order.
  h.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(16);
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["첫째 쪽", "둘째 쪽", "셋째 쪽"]);

  // Fail-closed refusal when a page carrying or crossing `data-eo-section-break` is reordered (DOM unchanged).
  const [sb1, sb2, sb3] = [...h.editor.children];
  currentEntries = [
    { el: sb1, page: 1, endPage: 1 },
    { el: sb2, page: 2, endPage: 2 },
    { el: sb3, page: 3, endPage: 3 },
  ];
  const refusedSecFrom = thumbsApi.reorderPageBlocks(h.editor, h.host.__CONSORSOFFICE_DOC_PAGES__, h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__, 1, 2);
  assert.equal(refusedSecFrom.ok, false);
  assert.match(refusedSecFrom.error, /구역/);
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["첫째 쪽", "둘째 쪽", "셋째 쪽"]);
  const refusedSecCross = thumbsApi.reorderPageBlocks(h.editor, h.host.__CONSORSOFFICE_DOC_PAGES__, h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__, 3, 1);
  assert.equal(refusedSecCross.ok, false);
  assert.match(refusedSecCross.error, /구역/);
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["첫째 쪽", "둘째 쪽", "셋째 쪽"]);

  // Fail-closed refusal when a block on the moved page or destination page spans multiple pages.
  const [live1, live2, live3] = [...h.editor.children];
  currentEntries = [
    { el: live1, page: 1, endPage: 2 },
    { el: live2, page: 2, endPage: 2 },
    { el: live3, page: 3, endPage: 3 },
  ];
  const refused = thumbsApi.reorderPageBlocks(h.editor, h.host.__CONSORSOFFICE_DOC_PAGES__, h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__, 1, 3);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /여러 쪽에 걸친/);
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["첫째 쪽", "둘째 쪽", "셋째 쪽"]);
  const refusedDest = thumbsApi.reorderPageBlocks(h.editor, h.host.__CONSORSOFFICE_DOC_PAGES__, h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__, 3, 1);
  assert.equal(refusedDest.ok, false);
  assert.match(refusedDest.error, /여러 쪽에 걸친/);
});

test("thumbnail drag moves a page only when the drag started on a thumbnail, and a cancelled drag clears its mark", async () => {
  const h = await openPages();
  const p1 = h.document.createElement("p");
  p1.textContent = "첫째 쪽";
  const p2 = h.document.createElement("p");
  p2.textContent = "둘째 쪽";
  p2.dataset.eoBreak = "page";
  const p3 = h.document.createElement("p");
  p3.textContent = "셋째 쪽";
  p3.dataset.eoBreak = "page";
  h.editor.replaceChildren(p1, p2, p3);
  const makePageNode = (txt) => {
    const d = h.document.createElement("div");
    d.className = "eo-print-page eo-print-doc-page";
    d.textContent = txt;
    return d;
  };
  h.host.__CONSORSOFFICE_OFFICE_PRINT__.buildPreview = async () => ({
    pages: [...h.editor.children].map((n) => makePageNode(n.textContent)),
    pageSizesMm: Array.from({ length: h.editor.children.length }, () => ({ width: 210, height: 297 })),
    paperMm: { width: 210, height: 297 },
  });
  Object.assign(h.host.__CONSORSOFFICE_DOC_PAGES__, {
    pageCount: () => h.editor.children.length,
    currentPage: () => 1,
    blockPages: () => [...h.editor.children].map((el, i) => ({ el, page: i + 1, endPage: i + 1 })),
    layoutNow: () => {},
  });
  await run(h, "view-page-thumbnails");
  const list = byId(h, "pages-thumbs-list");
  const shown = () => [...h.editor.children].map((n) => n.textContent);

  // A text or file drag from outside the list is not a page move, even when its text is a page number.
  const dst = [...list.children][2];
  dst.dispatchEvent({ type: "drop", target: dst, dataTransfer: { getData: () => "1" } });
  await flushAsyncTurns(10);
  assert.deepEqual(shown(), ["첫째 쪽", "둘째 쪽", "셋째 쪽"], "an external drop does not reorder pages");

  const src = [...list.children][0];
  const textOnly = { data: {}, setData(t, v) { this.data[t] = v; }, getData(t) { return this.data[t]; }, effectAllowed: "" };
  src.dispatchEvent({ type: "dragstart", target: src, dataTransfer: textOnly });
  assert.equal(src.classList.contains("dragging"), true);
  src.dispatchEvent({ type: "dragend", target: src, dataTransfer: textOnly });
  assert.equal(src.classList.contains("dragging"), false, "a cancelled drag clears the drag mark");
  [...list.children][2].dispatchEvent({ type: "drop", target: [...list.children][2], dataTransfer: { getData: () => "1" } });
  await flushAsyncTurns(10);
  assert.deepEqual(shown(), ["첫째 쪽", "둘째 쪽", "셋째 쪽"], "a cancelled drag leaves no page to move");

  // The thumbnail's own drag still reorders in one undo step.
  [...list.children][0].dispatchEvent({ type: "dragstart", target: [...list.children][0], dataTransfer: textOnly });
  [...list.children][2].dispatchEvent({ type: "dragover", target: [...list.children][2], dataTransfer: textOnly });
  [...list.children][2].dispatchEvent({ type: "drop", target: [...list.children][2], dataTransfer: textOnly });
  await flushAsyncTurns(20);
  assert.deepEqual(shown(), ["둘째 쪽", "셋째 쪽", "첫째 쪽"], "the thumbnail drag moves the page");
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
  const thumbsApi = h.host.__CONSORSOFFICE_PAGES_THUMBS__;
  const runs = h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__;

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

  const tocApi = h.host.__CONSORSOFFICE_DOC_TOC__;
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

test("PD-478 review fixes: template file input abandons tracked open, multi-section bg stays isolated, thumbnail Alt+Up restores focus, format TOC does not auto-insert", async () => {
  // 1. Template dialog `파일 열기…` (#doc-template-file-input) abandons tracked open only when open succeeds.
  const h = await openPages();
  const abandoned = [];
  h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
    isAvailable: () => true,
    windowCommand: async (cmd) => {
      abandoned.push(cmd);
      return { ok: true };
    },
  };
  let nextOpenResult = { ok: true, isTemplate: false };
  h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes = async () => nextOpenResult;
  await run(h, "doc-template-new");
  const fileInput = byId(h, "doc-template-file-input");
  const fakeFile = (name) => ({ name, size: 16, arrayBuffer: async () => new Uint8Array([80, 75, 3, 4]).buffer });

  // Failed open must keep tracked path intact.
  nextOpenResult = { ok: false };
  fileInput.files = [fakeFile("bad.docx")];
  fileInput.dispatchEvent({ type: "change", target: fileInput });
  await flushAsyncTurns(8);
  assert.deepEqual(abandoned, [], "failed template file open must not abandon tracked open");

  // Successful open (even .docx/.dotx/.template) must abandon tracked open so Ctrl+S never overwrites previous file.
  nextOpenResult = { ok: true };
  fileInput.files = [fakeFile("b.docx")];
  fileInput.dispatchEvent({ type: "change", target: fileInput });
  await flushAsyncTurns(8);
  assert.deepEqual(abandoned, ["abandonTrackedOpen"], "successful template file open must abandon previous tracked path");

  // 2. Format sidebar `목차` tab options do NOT insert a TOC when the document has none yet.
  const h1 = h.document.createElement("h1");
  h1.textContent = "제목 하나";
  const pBody = h.document.createElement("p");
  pBody.textContent = "본문";
  h.editor.replaceChildren(h1, pBody);
  h.selection.addRange(rangeOf(pBody.firstChild, 0, pBody.firstChild, 0));
  const scopeSel = byId(h, "pages-toc-scope");
  scopeSel.value = "section";
  scopeSel.dispatchEvent({ type: "change" });
  const showPages = byId(h, "pages-toc-show-pages");
  showPages.checked = false;
  showPages.dispatchEvent({ type: "change" });
  const fmtH2 = byId(h, "pages-toc-fmt-h2");
  fmtH2.checked = false;
  fmtH2.dispatchEvent({ type: "change" });
  await flushAsyncTurns(6);
  assert.equal(h.editor.querySelector("nav.eo-doc-toc"), null, "changing Format TOC options with no TOC must not insert one");

  // 3. Multi-section background color: setting section 0 pads sectionSetups to sectionCountOf(editor) with explicit null on section 1,
  //    and overlays/thumbnails do NOT leak section 0 / pageColor into section 1.
  const s0 = h.document.createElement("p");
  s0.textContent = "구역 1";
  s0.dataset.eoSectionBreak = "nextPage";
  const s1 = h.document.createElement("p");
  s1.textContent = "구역 2";
  h.editor.replaceChildren(s0, s1);
  h.selection.addRange(rangeOf(s0.firstChild, 0, s0.firstChild, 0));

  const secBg = byId(h, "pages-doc-section-bg");
  secBg.value = "#fff3cd";
  secBg.dispatchEvent({ type: "change" });
  await flushAsyncTurns(4);
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const meta0 = metaApi.readWordMeta(h.editor.dataset.eoWordMeta);
  assert.equal(meta0.sectionSetups?.length, 2, "sectionSetups must pad to sectionCountOf(editor)");
  assert.equal(meta0.sectionSetups[0].backgroundColor, "FFF3CD");
  assert.equal(meta0.sectionSetups[1].backgroundColor, null, "section 1 must record explicit null backgroundColor");

  // Reopened ODT carries pageColor="FFF3CD" (from Standard master) + sectionSetups=[{backgroundColor:"FFF3CD"},{backgroundColor:null}].
  h.editor.dataset.eoWordMeta = metaApi.wordMetaOfOpen({
    pageColor: "FFF3CD",
    sectionSetups: [{ backgroundColor: "FFF3CD" }, { backgroundColor: null }],
  }, "reopened.odt");
  const reopenedMeta = metaApi.readWordMeta(h.editor.dataset.eoWordMeta);
  assert.equal(reopenedMeta.sectionSetups[0].backgroundColor, "FFF3CD");
  assert.equal(reopenedMeta.sectionSetups[1].backgroundColor, null);
  const overlays = h.host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__;
  assert.equal(overlays.backgroundForPage("FFF3CD", reopenedMeta.sectionSetups, 0), "FFF3CD");
  assert.equal(overlays.backgroundForPage("FFF3CD", reopenedMeta.sectionSetups, 1), "");
  const layer = h.document.createElement("div");
  const sheet0 = h.document.createElement("div");
  const sheet1 = h.document.createElement("div");
  layer.appendChild(sheet0);
  layer.appendChild(sheet1);
  overlays.renderSheetOverlays(h.editor, layer, {
    pageCount: 2,
    units: [
      { el: s0, page: 0, endPage: 0 },
      { el: s1, page: 1, endPage: 1 },
    ],
  });
  assert.equal(sheet0.style.backgroundColor, "#FFF3CD");
  assert.equal(sheet1.style.backgroundColor, "var(--doc-paper)", "section 1 with explicit null must override inherited --doc-page-color");

  const thumbSecInfo = h.host.__CONSORSOFFICE_PAGES_THUMBS__.sectionInfoByPage(h.editor, {
    blockPages: () => [
      { el: s0, page: 1, endPage: 1 },
      { el: s1, page: 2, endPage: 2 },
    ],
  }, 2);
  assert.equal(thumbSecInfo[0].bg, "FFF3CD");
  assert.equal(thumbSecInfo[1].bg, "", "thumbnail for section 1 must not inherit section 0 / pageColor");

  // 4. Thumbnail keyboard Alt+ArrowUp restores focus to the moved target card (`toPage`) after refresh().
  const a = h.document.createElement("p");
  a.textContent = "1쪽";
  const b = h.document.createElement("p");
  b.textContent = "2쪽";
  b.dataset.eoBreak = "page";
  h.editor.replaceChildren(a, b);
  const makePageNode = (txt) => {
    const d = h.document.createElement("div");
    d.className = "eo-print-page eo-print-doc-page";
    d.textContent = txt;
    return d;
  };
  h.host.__CONSORSOFFICE_OFFICE_PRINT__.buildPreview = async () => ({
    pages: [...h.editor.children].map((n) => makePageNode(n.textContent)),
    pageSizesMm: [{ width: 210, height: 297 }, { width: 210, height: 297 }],
    paperMm: { width: 210, height: 297 },
  });
  Object.assign(h.host.__CONSORSOFFICE_DOC_PAGES__, {
    pageCount: () => h.editor.children.length,
    currentPage: () => 1,
    blockPages: () => [...h.editor.children].map((el, i) => ({ el, page: i + 1, endPage: i + 1 })),
    layoutNow: () => {},
  });
  await run(h, "view-page-thumbnails");
  const list = byId(h, "pages-thumbs-list");
  const card2 = [...list.children][1];
  card2.focus();
  const notCancelled = card2.dispatchEvent({
    type: "keydown",
    key: "ArrowUp",
    altKey: true,
    bubbles: true,
  });
  await flushAsyncTurns(10);
  assert.equal(notCancelled, false, "Alt+ArrowUp must call preventDefault()");
  assert.deepEqual([...h.editor.children].map((n) => n.textContent), ["2쪽", "1쪽"]);
  assert.equal(h.document.activeElement?.dataset?.page, "1", "focus must move to the destination card (toPage=1) after refresh");

  // 5. Reordering pages within section 2 (after a nextPage section break) preserves explicit page breaks across section boundary.
  const sec1p = h.document.createElement("p");
  sec1p.textContent = "1구역 1쪽";
  sec1p.dataset.eoSectionBreak = "nextPage";
  const sec2p1 = h.document.createElement("p");
  sec2p1.textContent = "2구역 2쪽";
  const sec2p2 = h.document.createElement("p");
  sec2p2.textContent = "2구역 3쪽";
  sec2p2.dataset.eoBreak = "page";
  h.editor.replaceChildren(sec1p, sec2p1, sec2p2);
  const thumbsApi = h.host.__CONSORSOFFICE_PAGES_THUMBS__;
  const runs = h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__;
  const secLayout = {
    blockPages: () => [...h.editor.children].map((el, i) => ({ el, page: i + 1, endPage: i + 1 })),
    layoutNow: () => {},
  };
  // Moving page 3 -> page 2 inside section 2 must drop eoBreak on the new section-2 start and add eoBreak="page" to the displaced page.
  assert.equal(thumbsApi.reorderPageBlocks(h.editor, secLayout, runs, 3, 2).ok, true);
  assert.deepEqual(
    [...h.editor.children].map((el) => [el.textContent, el.dataset.eoBreak || ""]),
    [
      ["1구역 1쪽", ""],
      ["2구역 3쪽", ""],
      ["2구역 2쪽", "page"],
    ],
    "moving page 3 to page 2 inside section 2 must keep page 3 separated by eoBreak=page",
  );
  // Moving page 2 -> page 3 inside section 2 must also preserve page separation.
  assert.equal(thumbsApi.reorderPageBlocks(h.editor, secLayout, runs, 2, 3).ok, true);
  assert.deepEqual(
    [...h.editor.children].map((el) => [el.textContent, el.dataset.eoBreak || ""]),
    [
      ["1구역 1쪽", ""],
      ["2구역 2쪽", ""],
      ["2구역 3쪽", "page"],
    ],
    "moving page 2 to page 3 inside section 2 must keep page 3 separated by eoBreak=page",
  );

  // 6. syncFormatTocPane updates formatTocOpts from an existing section TOC so #btn-pages-toc-insert honors synced scope/pages.
  scopeSel.value = "document";
  scopeSel.dispatchEvent({ type: "change" });
  showPages.checked = true;
  showPages.dispatchEvent({ type: "change" });
  const hSec1 = h.document.createElement("h1");
  hSec1.textContent = "1구역 제목";
  const pBreak = h.document.createElement("p");
  pBreak.textContent = "1구역 끝";
  pBreak.dataset.eoSectionBreak = "nextPage";
  const existingToc = h.document.createElement("nav");
  existingToc.className = "eo-doc-toc";
  existingToc.dataset.tocScope = "section";
  existingToc.dataset.tocPages = "false";
  const hSec2 = h.document.createElement("h1");
  hSec2.textContent = "2구역 제목";
  const pSec2 = h.document.createElement("p");
  pSec2.textContent = "2구역 본문";
  h.editor.replaceChildren(hSec1, pBreak, existingToc, hSec2, pSec2);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(pSec2.firstChild, 0, pSec2.firstChild, 0));
  h.host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__.syncFormatTocPane(h.document);
  assert.equal(byId(h, "pages-toc-scope").value, "section");
  assert.equal(byId(h, "pages-toc-show-pages").checked, false);
  // Remove the existing TOC and click insert: must insert with synced scope="section" and pages=false.
  existingToc.remove();
  byId(h, "btn-pages-toc-insert").dispatchEvent({ type: "click" });
  await flushAsyncTurns(6);
  const insertedToc = h.editor.querySelector("nav.eo-doc-toc");
  assert.ok(insertedToc, "insert button must create a TOC");
  const insertedOpts = h.host.__CONSORSOFFICE_DOC_TOC__.optionsOf(insertedToc);
  assert.equal(insertedOpts.scope, "section", "insert button must honor synced section scope");
  assert.equal(insertedOpts.pages, false, "insert button must honor synced pages=false option");
});

test("R2-P0-02: Pages selectionchange avoids custom-select rebuild churn, style thrashing, and repeated eoWordMeta JSON.parse", async () => {
  const h = await openPages();
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  h.editor.dataset.eoWordMeta = metaApi.packWordMeta({
    pageColor: "FFF8E1",
    styles: [
      { name: "강조 A", font: "맑은 고딕", sizeHalfPt: 24, bold: true },
      { name: "강조 B", font: "맑은 고딕", sizeHalfPt: 22, italic: true },
    ],
  });
  h.host.__CONSORSOFFICE_PAGES_UI__.sync("DOC");

  // Count DOM allocations and readWordMeta calls during repeated selectionchange events.
  const origCreate = h.document.createElement.bind(h.document);
  let createdButtons = 0;
  let createdOptions = 0;
  let createdSpans = 0;
  h.document.createElement = function (tag) {
    const t = String(tag).toLowerCase();
    if (t === "button") createdButtons += 1;
    else if (t === "option") createdOptions += 1;
    else if (t === "span") createdSpans += 1;
    return origCreate(tag);
  };
  let readMetaCalls = 0;
  const origReadMeta = metaApi.readWordMeta;
  metaApi.readWordMeta = function (...args) {
    readMetaCalls += 1;
    return origReadMeta.apply(this, args);
  };

  for (let i = 0; i < 15; i += 1) {
    h.document.dispatchEvent({ type: "selectionchange" });
  }
  assert.equal(createdButtons, 0, "selectionchange must not rebuild custom-select option buttons");
  assert.equal(createdOptions, 0, "selectionchange must not thrash custom style <option> elements");
  assert.equal(createdSpans, 0, "selectionchange must not rebuild custom-select sizer spans");
  assert.equal(readMetaCalls, 0, "unchanged eoWordMeta must hit peekWordMeta cache");

  // Adding a new custom style still updates options and rebuilds the custom-select menu.
  h.editor.dataset.eoWordMeta = metaApi.packWordMeta({
    pageColor: "FFF8E1",
    styles: [
      { name: "강조 A", font: "맑은 고딕", sizeHalfPt: 24, bold: true },
      { name: "강조 B", font: "맑은 고딕", sizeHalfPt: 22, italic: true },
      { name: "강조 C", font: "맑은 고딕", sizeHalfPt: 20 },
    ],
  });
  h.document.dispatchEvent({ type: "selectionchange" });
  const styleSel = byId(h, "pages-insp-style");
  const styleValues = Array.from(styleSel.children).map((o) => o.value);
  assert.ok(styleValues.includes("강조 C"), "new custom style appears in pages-insp-style");
  assert.ok(createdButtons > 0, "changing select options triggers custom-select rebuild");

  // Closing the inspector skips inspector sync work entirely on selectionchange.
  byId(h, "btn-pages-inspector-close")?.click?.();
  createdButtons = 0;
  createdOptions = 0;
  readMetaCalls = 0;
  h.editor.dataset.eoWordMeta = metaApi.packWordMeta({ pageColor: "E8F5E9", styles: [] });
  h.document.dispatchEvent({ type: "selectionchange" });
  assert.equal(createdButtons, 0, "closed inspector skips custom-select rebuilds");
  assert.equal(createdOptions, 0, "closed inspector skips option updates");
  assert.equal(readMetaCalls, 0, "closed inspector skips metadata reads");
});

test("R2-P0-02 regression: custom-select detects optgroup boundary moves and Pages custom style avoids value thrash", async () => {
  const h = await openPages();
  const cs = h.host.__CONSORSOFFICE_CUSTOM_SELECT__;

  // 1. Moving an <option> across an <optgroup> boundary (keeping flat option order) MUST rebuild menu.
  const wrap = h.document.createElement("div");
  const sel = h.document.createElement("select");
  sel.id = "test-optgroup-move";
  sel.className = "dialog-select";
  const opt1 = h.document.createElement("option");
  opt1.value = "1";
  opt1.textContent = "One";
  const grp = h.document.createElement("optgroup");
  grp.setAttribute("label", "Group A");
  const opt2 = h.document.createElement("option");
  opt2.value = "2";
  opt2.textContent = "Two";
  grp.appendChild(opt2);
  sel.appendChild(opt1);
  sel.appendChild(grp);
  wrap.appendChild(sel);
  h.document.body.appendChild(wrap);
  cs.enhanceCustomSelects(h.document, wrap);

  const menu = sel.parentElement.querySelector(".custom-select-menu");
  assert.deepEqual(
    menu.children.map((c) => c.className),
    ["custom-select-option", "custom-select-group", "custom-select-option"],
    "initial menu places option 1 before group header",
  );

  // Move opt1 inside grp before opt2: flat option list is still [opt1, opt2] and group label is still "Group A".
  grp.insertBefore(opt1, opt2);
  cs.syncCustomSelect(sel);
  assert.deepEqual(
    menu.children.map((c) => c.className),
    ["custom-select-group", "custom-select-option", "custom-select-option"],
    "moving option into optgroup must rebuild custom-select menu in new group order",
  );

  // 2. Pages selectionchange on a custom-styled paragraph must not flip pages-insp-style value twice.
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  h.editor.dataset.eoWordMeta = metaApi.packWordMeta({
    styles: [{ name: "강조 A", font: "맑은 고딕", sizeHalfPt: 24, bold: true }],
  });
  const p = h.editor.querySelector("p") || h.editor.children[0];
  p.dataset.eoStyle = "강조 A";
  h.host.getSelection = () => ({ rangeCount: 1, anchorNode: p, focusNode: p, isCollapsed: true, getRangeAt: () => ({ startContainer: p, endContainer: p, commonAncestorContainer: p, collapsed: true }) });
  h.host.__CONSORSOFFICE_PAGES_UI__.sync("DOC");

  const styleSel = byId(h, "pages-insp-style");
  assert.equal(styleSel.value, "강조 A", "custom style selected initially");
  const valDesc = Object.getOwnPropertyDescriptor(styleSel, "value");
  let valueWrites = 0;
  Object.defineProperty(styleSel, "value", {
    configurable: true,
    get() { return valDesc.get.call(this); },
    set(v) { valueWrites += 1; valDesc.set.call(this, v); },
  });

  h.document.dispatchEvent({ type: "selectionchange" });
  assert.equal(styleSel.value, "강조 A", "custom style remains selected after selectionchange");
  assert.equal(valueWrites, 0, "selectionchange on unchanged custom style must not thrash pages-insp-style.value");

  // 3. peekWordMeta returns a deeply frozen read-only object so callers cannot poison the shared cache.
  const peeked = metaApi.peekWordMeta(h.editor.dataset.eoWordMeta);
  assert.equal(Object.isFrozen(peeked), true, "peekWordMeta root is frozen");
  assert.equal(Object.isFrozen(peeked.styles), true, "peekWordMeta styles array is frozen");
  assert.equal(Object.isFrozen(peeked.styles[0]), true, "peekWordMeta style entries are frozen");
  assert.throws(() => { peeked.styles.push({ name: "poison" }); }, TypeError);
});


test("Pages format TOC change keeps the block's blank dot fill while updating its scope", async () => {
  const h = await openPages();
  const editor = h.editor;
  editor.replaceChildren();
  const h1 = h.document.createElement("h1");
  h1.textContent = "제목";
  const body = h.document.createElement("p");
  body.textContent = "본문";
  editor.appendChild(h1);
  editor.appendChild(body);
  const toc = h.host.__CONSORSOFFICE_DOC_TOC__;
  toc.applyToc(editor, 3, null, { pages: true, dots: false });
  const nav = editor.querySelector("nav.eo-doc-toc");
  assert.equal(toc.optionsOf(nav).dots, false);
  const scope = byId(h, "pages-toc-scope");
  scope.value = "section";
  scope.dispatchEvent({ type: "change" });
  await flushAsyncTurns(6);
  assert.equal(toc.optionsOf(editor.querySelector("nav.eo-doc-toc")).dots, false, "the blank fill stays through a format change");
});
