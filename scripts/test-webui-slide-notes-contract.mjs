import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoDeck } from "./test-support/demo-fixtures.mjs";

// PD-926: SLIDE speaker notes and handout/notes-page contract. Notes survive editor
// edits, undo, slide management and save/restore; damaged notes, masters and footer
// fields fail closed; switching modules or decks leaves no open master/notes state.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const $ = (document, id) => document.getElementById(id);
const thumbs = (document) => Array.from(document.querySelectorAll("#slide-thumb-list .slide-thumb"));

function load(...parts) {
  const env = {};
  for (const part of parts) loadUiModule(UI(part), env);
  return env;
}

async function openSlide(win) {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=" + win });
  await openDemoDeck(h.document);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(8);
  return h;
}

function typeNotes(notes, text) {
  notes.focus();
  notes.dispatchEvent({ type: "beforeinput", target: notes });
  notes.value = text;
  notes.dispatchEvent({ type: "input", target: notes });
}

test("notes edits round-trip through undo/redo, slide switches and slide management", async () => {
  const h = await openSlide("w-slide-notes-edit");
  const { document, sandbox, userClick } = h;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const notes = $(document, "slide-presenter-notes");

  assert.equal(typeof canvas.currentSlide().notes, "string");
  const original = canvas.currentSlide().notes;
  typeNotes(notes, "첫 줄\n\n둘째 줄");
  assert.equal(canvas.currentSlide().notes, "첫 줄\n\n둘째 줄");
  notes.blur();
  sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().notes, original, "undo restores the previous notes");
  assert.equal(notes.value, original, "the notes box follows the restored model");
  sandbox.dispatchWindowKeydown({ key: "y", ctrlKey: true });
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().notes, "첫 줄\n\n둘째 줄", "redo restores the edit");

  // Each slide keeps its own note when the active slide changes.
  userClick(thumbs(document)[1]);
  await flushAsyncTurns(4);
  assert.match(notes.value, /다양한 문서 포맷/);
  typeNotes(notes, "둘째 슬라이드 노트");
  notes.blur();
  userClick(thumbs(document)[0]);
  await flushAsyncTurns(4);
  assert.equal(notes.value, "첫 줄\n\n둘째 줄");
  userClick(thumbs(document)[1]);
  await flushAsyncTurns(4);
  assert.equal(notes.value, "둘째 슬라이드 노트");

  // Duplicate copies notes; editing the copy leaves the source alone.
  userClick($(document, "btn-slide-duplicate"));
  await flushAsyncTurns(4);
  assert.equal(thumbs(document).length, 4);
  assert.equal(notes.value, "둘째 슬라이드 노트");
  typeNotes(notes, "복제본 노트");
  notes.blur();
  assert.equal(canvas.currentSlide().notes, "복제본 노트");

  // Copy and paste of a slide carries its note and stays independent afterwards.
  const sourceThumb = thumbs(document)[1];
  sourceThumb.dispatchEvent({ type: "contextmenu", target: sourceThumb, clientX: 10, clientY: 10 });
  userClick(document.querySelector('#slide-context-menu [data-slide-action="copy"]'));
  await flushAsyncTurns(2);
  userClick(thumbs(document)[0]);
  await flushAsyncTurns(2);
  const targetThumb = thumbs(document)[0];
  targetThumb.dispatchEvent({ type: "contextmenu", target: targetThumb, clientX: 10, clientY: 10 });
  userClick(document.querySelector('#slide-context-menu [data-slide-action="paste"]'));
  await flushAsyncTurns(4);
  assert.equal(thumbs(document).length, 5);
  assert.equal(notes.value, "둘째 슬라이드 노트");
  typeNotes(notes, "붙여넣은 노트");
  notes.blur();
  assert.equal(canvas.currentSlide().notes, "붙여넣은 노트");
  userClick(thumbs(document)[2]);
  await flushAsyncTurns(4);
  assert.equal(notes.value, "둘째 슬라이드 노트", "editing the pasted slide does not change the source notes");

  // Moving keeps the note with its slide; deleting removes it and undo restores it.
  const movedText = notes.value;
  userClick($(document, "btn-slide-move-up"));
  await flushAsyncTurns(4);
  assert.equal(notes.value, movedText);
  assert.equal(thumbs(document)[1].classList.contains("active"), true);
  const beforeDelete = thumbs(document).length;
  userClick($(document, "btn-slide-delete"));
  await flushAsyncTurns(4);
  assert.equal(thumbs(document).length, beforeDelete - 1);
  sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(4);
  assert.equal(thumbs(document).length, beforeDelete);
  userClick(thumbs(document)[1]);
  await flushAsyncTurns(4);
  assert.equal(notes.value, movedText, "undo restores the deleted slide with its note");
});

test("notes survive module switches, save payloads and decoded deck hydration", async () => {
  const h = await openSlide("w-slide-notes-state");
  const { document } = h;
  const notes = $(document, "slide-presenter-notes");
  typeNotes(notes, "  모듈 전환 노트\n\n둘째 단락  ");
  notes.blur();

  switchModule(document, "DOC");
  await flushAsyncTurns(4);
  switchModule(document, "SLIDE");
  await flushAsyncTurns(4);
  assert.equal(notes.value, "  모듈 전환 노트\n\n둘째 단락  ", "switching modules keeps the slide note");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  assert.equal(canvas.currentSlide().notes, "  모듈 전환 노트\n\n둘째 단락  ");

  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const wire = codec.serializeDeckPayload([canvas.currentSlide()], document, null);
  assert.equal(wire.slides[0].notes, "모듈 전환 노트\n\n둘째 단락", "the save payload trims only the edges");
  const back = codec.hydrateDecodedDeck(JSON.parse(JSON.stringify(wire)), () => ({}));
  assert.equal(back[0].notes, "모듈 전환 노트\n\n둘째 단락");

  // Corrupt notes types fail closed instead of stringifying into the model or save payload.
  const hostileWire = codec.serializeDeckPayload([{ title: "x", lower: "", notes: { bad: true }, layout: "blank", transition: "none", elements: [] }], document, null);
  assert.equal(hostileWire.slides[0].notes, "");
  const hostile = codec.hydrateDecodedDeck({ aspect: "16:9", slides: [{ title: "x", bullets: [], notes: ["bad"] }] }, () => ({}));
  assert.equal(hostile[0].notes, "");
});

test("handout/notes pages reject damaged notes, masters and footer fields", () => {
  const env = load("slide-handout.js");
  const h = env.__CONSORSOFFICE_SLIDE_HANDOUT__;
  assert.deepEqual(h.handoutHeaderFooter(), { date: null, header: "", footer: "", pageNumber: false });
  assert.deepEqual(
    h.setHandoutHeaderFooter({ header: ["x"], footer: 42, pageNumber: "true", date: { kind: "fixed", text: 123 } }),
    { date: { kind: "auto" }, header: "", footer: "", pageNumber: false }
  );
  assert.deepEqual(
    h.setHandoutHeaderFooter({ header: " 머리글\u0007 ", footer: " 바닥글 ", pageNumber: true, date: { kind: "fixed", text: "2026\u0000-12-25" } }),
    { date: { kind: "fixed", text: "2026-12-25" }, header: "머리글", footer: "바닥글", pageNumber: true }
  );
  h.setHandoutHeaderFooter(null);
  assert.equal(h.setLayout("handout7"), false);
  assert.equal(h.setLayout("notes"), true);

  const document = {
    createElement(tag) {
      return { tagName: tag, className: "", style: {}, dataset: {}, textContent: "", children: [], appendChild(child) { this.children.push(child); } };
    },
  };
  const stageOf = () => document.createElement("div");
  const base = { document, pageClass: "page", paperClass: "paper", ratio: 16 / 9, stageOf };
  const badPages = h.buildPages({
    ...base,
    items: [[{ title: 12, lower: 34, notes: { bad: true } }, 0]],
    notesMaster: { landscape: "true", fontSizePt: "15", colorHex: ["112233"], font: "나눔\u0000<>\"&고딕", backgroundHex: ["FFFFFF"] },
  });
  assert.equal(badPages.length, 1);
  assert.equal(badPages[0].dataset.orientation, undefined, "string landscape is not accepted");
  const badNotes = badPages[0].children[0].children[1];
  assert.equal(badNotes.textContent, "", "non-string notes are not printed");
  assert.equal(badNotes.style.fontSize, undefined, "string font size is not accepted");
  assert.equal(badNotes.style.color, undefined, "array color is not accepted");
  assert.equal(badNotes.style.fontFamily, "\"나눔고딕\"");
  assert.equal(badPages[0].style.backgroundColor, undefined);

  const goodPages = h.buildPages({
    ...base,
    items: [[{ title: "제목", lower: "본문", notes: "  발표 노트  " }, 0]],
    notesMaster: { landscape: true, fontSizePt: 14, colorHex: "#aabbcc", font: "나눔고딕" },
  });
  const goodNotes = goodPages[0].children[0].children[1];
  assert.equal(goodNotes.textContent, "발표 노트");
  assert.equal(goodPages[0].dataset.orientation, "landscape");
  assert.equal(goodNotes.style.fontSize, "14pt");
  assert.equal(goodNotes.style.color, "#AABBCC");

  // The default 전체 페이지 슬라이드 layout is not a notes-page layout.
  assert.equal(h.setLayout("slides"), true);
  assert.deepEqual(h.buildPages({ ...base, items: [[{ title: "제목", notes: "노트" }, 0]] }), []);
});

test("deck switch closes an open notes/handout master view and resets its controls", async () => {
  const h = await openSlide("w-slide-notes-switch");
  const { document } = h;
  const panel = $(document, "slide-master-view-panel");
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("notes-master"), true);
  assert.equal(panel.hidden, false);
  assert.equal(panel.dataset.masterMode, "notes");
  assert.equal($(document, "slide-workspace").hidden, true);

  // Replacing the deck while the view is open closes it against stale notes settings.
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  await openDemoDeck(document);
  await flushAsyncTurns(8);
  assert.equal(panel.hidden, true, "a new deck does not inherit the master view");
  assert.equal(panel.dataset.masterMode, "");
  assert.equal($(document, "slide-workspace").hidden, false);
  assert.equal(canvas.currentSlide().notesMaster, undefined, "the new deck has no stale master settings");
  assert.match($(document, "slide-presenter-notes").value, /핵심 메시지/);
});

test("handout master and notes master round-trip notes settings and handout footer through deck JSON", () => {
  const env = load("slide-fx.js", "slide-ext.js");
  const ext = env.__CONSORSOFFICE_SLIDE_EXT__;
  assert.equal(ext.normalizeHandoutFooter({ date: { kind: "bogus" }, header: 1, footer: ["x"], pageNumber: "true" }), null);
  assert.deepEqual(
    ext.normalizeHandoutFooter({ header: " 머리글\u0001 ", footer: " 바닥글 ", pageNumber: true, date: { kind: "fixed", text: "2026\u0085" } }),
    { date: { kind: "fixed", text: "2026" }, header: "머리글", footer: "바닥글", pageNumber: true }
  );
  for (const bad of [true, false, [], {}, NaN, Infinity, "abc", 5, 99, Symbol("x")]) {
    assert.equal(ext.normalizeHandoutMaster({ slidesPerPage: bad, backgroundHex: "123456" })?.slidesPerPage, 6);
  }
  assert.equal(ext.normalizeHandoutMaster({ slidesPerPage: 4, backgroundHex: ["123456"] })?.backgroundHex, undefined);
  for (const bad of [null, undefined, "", true, false, [], [12], {}, NaN, Infinity, "abc", Symbol("x")]) {
    assert.equal(ext.normalizeNotesMaster({ landscape: true, fontSizePt: bad })?.fontSizePt, undefined);
  }
  const notes = ext.normalizeNotesMaster({ landscape: true, fontSizePt: "12.345", font: "나눔\u0000<>\"&고딕", colorHex: "#aabbcc" });
  assert.deepEqual(notes, { landscape: true, font: "나눔고딕", fontSizePt: 12.35, colorHex: "AABBCC", showHeader: true, showDate: true, showFooter: true, showPageNumber: true });
  assert.equal(ext.normalizeNotesMaster({ landscape: true, fontSizePt: 72, colorHex: ["123456"] })?.colorHex, undefined);
});
