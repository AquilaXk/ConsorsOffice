import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, createSelection, build, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";

// Footnote/endnote contract for DOC, HWP fallback, and Pages settings:
// insertion, document-order numbering, separator, placement, delete renumbering, save/open
// roundtrip, corrupt-input rejection, referenced-but-missing items, orphans, and empty files.

const bytesOf = (text) => new TextEncoder().encode(text).length;

function makeNoteItem(document, id, text) {
  const item = document.createElement("div");
  item.className = "eo-doc-note-item";
  item.dataset.eoNoteId = String(id);
  const num = document.createElement("span");
  num.className = "eo-doc-note-num";
  const body = document.createElement("p");
  body.className = "eo-doc-note-body";
  body.textContent = text;
  item.appendChild(num);
  item.appendChild(body);
  return item;
}

test("DOC keeps 2048 footnotes plus an endnote, bounds UTF-8 note text, and rejects invalid kinds", async () => {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search: "?module=DOC&win=w-note-capacity" });
  await flushAsyncTurns(10);
  const { document } = h;
  const host = document.defaultView;
  const editor = document.getElementById("doc-editor");
  const api = host.__CONSORSOFFICE_DOC_NOTES_API__;
  const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;
  const wire = host.__CONSORSOFFICE_DOC_NOTES_WIRE__;

  editor.replaceChildren();
  const longPara = build(document, editor, p("긴 각주 문단"));
  selection.addRange(rangeOf(longPara.firstChild, 2, longPara.firstChild, 2));
  assert.equal(api.insertNote("bogus", "무시").changed, false, "unknown note kinds are rejected");
  assert.equal(api.insertNote("footnote", "가".repeat(30000)).changed, true);
  const longBody = editor.querySelector('section[data-eo-notes="footnote"] .eo-doc-note-body');
  assert.ok(longBody, "long footnote body exists");
  assert.ok(bytesOf(longBody.textContent) <= 65536, "inserted note text stays within the 65,536-byte limit");
  assert.equal(longBody.textContent, "가".repeat(Math.floor(65536 / 3)), "UTF-8 cut keeps whole code points");
  assert.ok(bytesOf(meta.collectDocAnnotations(editor).notes[0].text) <= 65536, "saved note text stays within the byte limit");

  const paragraph = document.createElement("p");
  const footnoteSection = document.createElement("section");
  footnoteSection.dataset.eoNotes = "footnote";
  const endnoteSection = document.createElement("section");
  endnoteSection.dataset.eoNotes = "endnote";
  for (let i = 1; i <= 2048; i += 1) {
    const sup = document.createElement("sup");
    sup.className = "eo-note-ref";
    sup.dataset.eoNoteKind = "footnote";
    sup.dataset.eoNoteId = String(i);
    sup.textContent = "1)";
    paragraph.appendChild(sup);
    footnoteSection.appendChild(makeNoteItem(document, i, `각주 ${i}`));
  }
  const endRef = document.createElement("sup");
  endRef.className = "eo-note-ref";
  endRef.dataset.eoNoteKind = "endnote";
  endRef.dataset.eoNoteId = "1";
  endRef.textContent = "1)";
  paragraph.appendChild(endRef);
  endnoteSection.appendChild(makeNoteItem(document, 1, "마지막 미주"));
  editor.replaceChildren(paragraph, footnoteSection, endnoteSection);

  const collected = meta.collectDocAnnotations(editor);
  assert.equal(collected.notes.length, 2049, "the combined 4096-note engine bound keeps every note");
  assert.deepEqual(collected.notes.at(-1), { id: 1, kind: "endnote", text: "마지막 미주" });
  const specs = wire.annotationSectionSpecs(collected);
  assert.deepEqual(specs.map((s) => [s.data.eoNotes, s.children.length]), [["footnote", 2048], ["endnote", 1]]);

  const longSpec = wire.annotationSectionSpecs({
    notes: [
      { id: 1, kind: "footnote", text: "가".repeat(30000) },
      { id: true, kind: "footnote", text: "무시" },
      { id: 2, kind: "footnote", text: { bad: true } },
      { id: 3, kind: "footnote", text: "남김" },
    ],
  });
  assert.equal(longSpec.length, 1);
  assert.deepEqual(longSpec[0].children.map((c) => c.data.eoNoteId), ["1", "3"], "malformed note ids and texts are dropped");
  assert.ok(bytesOf(longSpec[0].children[0].children[1].children[0].v) <= 65536);
});

test("DOC drops orphan note items, keeps referenced-but-missing notes, and rejects malformed decoded notes", async () => {
  let decodedPayload = null;
  const selection = createSelection();
  const h = await createWorkspaceHarness({
    selection,
    search: "?module=DOC&win=w-note-corrupt",
    hostEnvExtras: { confirm: () => true },
    testIpc: async (command, payload) => {
      if (command === "get_workspace_bootstrap") {
        return { platform: "macOS", shortcutModifier: "⌘", recentFormatFilters: ["전체"], openTabs: [] };
      }
      if (command === "convert_document_format") {
        const req = JSON.parse(payload);
        if (req.action === "decode") return decodedPayload;
      }
      return { status: "ok" };
    },
  });
  await flushAsyncTurns(10);
  const { document } = h;
  const host = document.defaultView;
  const editor = document.getElementById("doc-editor");
  const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;

  decodedPayload = {
    status: "OK",
    module: "DOC",
    format: "docx",
    kind: "document",
    itemCount: 1,
    blocks: [
      {
        type: "paragraph",
        runs: [
          { text: "본문" },
          { text: "", noteRef: { kind: "footnote", id: 5 } },
          { text: "", noteRef: { kind: "footnote", id: true } },
          { text: "", noteRef: { kind: "footnote", id: 4294967296 } },
          { text: "", noteRef: { kind: "endnote", id: 2 } },
        ],
      },
    ],
    notes: [
      { id: 5, kind: "footnote", text: "참조 각주" },
      { id: true, kind: "footnote", text: "무시" },
      { id: 9, kind: "footnote", text: "고아 각주" },
      { id: 2, kind: "endnote", text: { bad: true } },
    ],
  };
  const opened = await host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(
    "각주경계.docx",
    new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
  );
  await flushAsyncTurns(12);
  assert.equal(opened.ok, true);
  assert.deepEqual(
    [...editor.querySelectorAll("sup.eo-note-ref")].map((r) => [r.dataset.eoNoteKind, r.dataset.eoNoteId, r.textContent]),
    [["footnote", "5", "1)"], ["endnote", "2", "1)"]],
    "malformed note references are rejected and valid references remain",
  );
  const fnItems = editor.querySelectorAll('section[data-eo-notes="footnote"] .eo-doc-note-item');
  assert.equal(fnItems.length, 1, "orphan note item is removed");
  assert.equal(fnItems[0].dataset.eoNoteId, "5");
  assert.equal(fnItems[0].querySelector(".eo-doc-note-body").textContent, "참조 각주");
  const enItems = editor.querySelectorAll('section[data-eo-notes="endnote"] .eo-doc-note-item');
  assert.equal(enItems.length, 1, "referenced-but-missing note gets its placeholder item");
  assert.equal(enItems[0].dataset.eoNoteId, "2");
  assert.equal(enItems[0].querySelector(".eo-doc-note-body").textContent, "");
  assert.deepEqual(meta.collectDocAnnotations(editor).notes, [
    { id: 5, kind: "footnote", text: "참조 각주" },
    { id: 2, kind: "endnote", text: "" },
  ]);
  const children = Array.from(editor.children);
  assert.ok(children.indexOf(editor.querySelector('section[data-eo-notes="footnote"]')) < children.indexOf(editor.querySelector('section[data-eo-notes="endnote"]')), "footnotes section stays before endnotes");
});

test("HWP window inserts both note kinds from its menu and renumbers after deletion", async () => {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search: "?module=HWP&win=w-note-hwp" });
  await flushAsyncTurns(10);
  const { document, userClick } = h;
  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  const p1 = build(document, editor, p("첫째 문단"));
  const p2 = build(document, editor, p("둘째 문단"));
  const footMenu = studioItem(document, "mod-footnote");
  const endMenu = studioItem(document, "mod-endnote");

  selection.addRange(rangeOf(p1.firstChild, 2, p1.firstChild, 2));
  userClick(footMenu);
  await flushAsyncTurns(6);
  selection.addRange(rangeOf(p2.firstChild, 2, p2.firstChild, 2));
  userClick(footMenu);
  await flushAsyncTurns(6);
  selection.addRange(rangeOf(p2.firstChild, 0, p2.firstChild, 0));
  userClick(endMenu);
  await flushAsyncTurns(6);

  const refs = (kind) => [...editor.querySelectorAll(`sup.eo-note-ref[data-eo-note-kind="${kind}"]`)];
  assert.equal(refs("footnote").length, 2, "HWP menu inserts footnotes");
  assert.equal(refs("endnote").length, 1, "HWP menu 미주 inserts an endnote");
  assert.deepEqual(refs("footnote").map((r) => r.textContent), ["1)", "2)"]);
  assert.deepEqual(
    [...editor.querySelectorAll('section[data-eo-notes="footnote"] .eo-doc-note-num')].map((n) => n.textContent),
    ["1)", "2)"],
  );
  const fnSection = editor.querySelector('section[data-eo-notes="footnote"]');
  const enSection = editor.querySelector('section[data-eo-notes="endnote"]');
  assert.ok(fnSection && enSection);
  const sections = Array.from(editor.children);
  assert.ok(sections.indexOf(fnSection) < sections.indexOf(enSection), "footnote section precedes endnote section");

  const bodies = [fnSection.querySelectorAll(".eo-doc-note-body")[0], fnSection.querySelectorAll(".eo-doc-note-body")[1]];
  bodies[0].textContent = "첫 각주";
  bodies[1].textContent = "둘째 각주";
  refs("footnote")[0].remove();
  editor.dispatchEvent({ type: "input", target: p1 });
  await flushAsyncTurns(8);
  assert.deepEqual(refs("footnote").map((r) => r.textContent), ["1)"], "HWP deletion renumbers remaining footnote");
  const remaining = fnSection.querySelectorAll(".eo-doc-note-item");
  assert.equal(remaining.length, 1, "orphan footnote item removed in HWP window");
  assert.equal(remaining[0].querySelector(".eo-doc-note-num").textContent, "1)");
  assert.equal(remaining[0].querySelector(".eo-doc-note-body").textContent, "둘째 각주");
  assert.equal(refs("endnote")[0].textContent, "1)");
});

test("Pages document note settings cross-reference their options and roundtrip with notes", async () => {
  const h = await createRunHarness([p("첫 문단 본문")]);
  const { document } = h;
  h.editor.dataset.eoDocFlavor = "pages";
  document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(8);
  const byId = (id) => document.getElementById(id);
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const options = (id) => Array.from(byId(id).querySelectorAll("option")).map((o) => [o.value, o.textContent.trim()]);
  assert.deepEqual(options("pages-doc-note-kind"), [["footnote", "각주"], ["endnote", "문서 미주"], ["section-endnote", "구역 미주"]]);
  assert.deepEqual(options("pages-doc-note-format"), [["decimal", "1, 2, 3"], ["roman", "i, ii, iii"], ["symbol", "*, †, ‡"]]);
  assert.deepEqual(options("pages-doc-note-numbering"), [["continuous", "연속"], ["page", "페이지마다"], ["section", "구역마다"]]);
  assert.equal(document.querySelector('label[for="pages-doc-note-kind"]').textContent, "종류");
  assert.equal(document.querySelector('label[for="pages-doc-note-format"]').textContent, "번호 서식");
  assert.equal(document.querySelector('label[for="pages-doc-note-numbering"]').textContent, "번호 매기기");

  const change = (id, value) => {
    const el = byId(id);
    el.value = value;
    el.dispatchEvent({ type: "change", target: el, bubbles: true });
  };
  const notesApi = h.host.__CONSORSOFFICE_DOC_NOTES_API__;
  h.selection.addRange(rangeOf(h.blocks[0].firstChild, 2, h.blocks[0].firstChild, 2));
  assert.equal(notesApi.insertNote("footnote", "Pages 각주").changed, true);
  assert.equal(notesApi.run("mod-endnote").changed, true);
  assert.equal(h.editor.querySelectorAll('section[data-eo-notes="footnote"] .eo-doc-note-item').length, 1);
  assert.equal(h.editor.querySelectorAll('section[data-eo-notes="endnote"] .eo-doc-note-item').length, 1);

  change("pages-doc-note-kind", "section-endnote");
  change("pages-doc-note-format", "symbol");
  change("pages-doc-note-numbering", "page");
  await flushAsyncTurns(4);
  assert.deepEqual(metaApi.wordMetaPayload(h.editor.dataset.eoWordMeta).pagesNotes, { kind: "section-endnote", format: "symbol", numbering: "page" });
  const reopened = metaApi.wordMetaOfOpen({ pagesNotes: { kind: "section-endnote", format: "symbol", numbering: "page" } }, "노트.pages");
  h.editor.dataset.eoWordMeta = reopened;
  h.host.__CONSORSOFFICE_PAGES_UI__.syncInspectorValues();
  assert.equal(byId("pages-doc-note-kind").value, "section-endnote");
  assert.equal(byId("pages-doc-note-format").value, "symbol");
  assert.equal(byId("pages-doc-note-numbering").value, "page");

  change("pages-doc-note-kind", "evil");
  change("pages-doc-note-format", "lowerRoman");
  change("pages-doc-note-numbering", "never");
  await flushAsyncTurns(4);
  const sanitized = metaApi.readWordMeta(h.editor.dataset.eoWordMeta).pagesNotes;
  assert.equal(sanitized?.kind === "evil" || sanitized?.format === "lowerRoman" || sanitized?.numbering === "never", false, "hostile settings values are rejected");
});
