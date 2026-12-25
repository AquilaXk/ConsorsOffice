import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// PD-941: slide layout and placeholder contracts: strict layout/role acceptance, unique element ids,
// dead references after cut/delete, and state isolation across slide/deck/module switches.

async function openSlide(win = "w-slide-layout-pd941") {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=" + win });
  await flushAsyncTurns(10);
  return h;
}

const addTextbox = (canvas, over = {}) => canvas.addElement({
  kind: "textbox", x: 40, y: 40, w: 300, h: 60, text: "글", fontSizePt: 18, ...over,
});

test("PD-941 layout actions reject unknown names, preserve objects and undo in one step", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const dialogs = canvas.dialogs;
  const stage = h.document.getElementById("slide-stage-box");
  const first = addTextbox(canvas, { role: "title", text: "제목 자리" });
  const second = canvas.addElement({ kind: "shape", x: 80, y: 160, w: 180, h: 90, text: "도형" });
  assert.ok(first && second);
  assert.equal(canvas.setSlideLayout("sectionHeader"), true);
  assert.equal(stage.dataset.layout, "sectionHeader");
  assert.deepEqual(canvas.getElements().map((e) => [e.id, e.role ?? null, e.text]), [
    [first.id, "title", "제목 자리"], [second.id, null, "도형"],
  ]);
  for (const hostile of ["__proto__", "constructor", "COMPARISON", "comparison ", "", null, 7, {}]) {
    assert.equal(canvas.setSlideLayout(hostile), false, String(hostile));
    dialogs.runSlideMenuAction("set-layout:" + String(hostile));
    assert.equal(canvas.currentSlide().layout, "sectionHeader", String(hostile));
  }
  dialogs.openLayoutDialog();
  const select = h.document.getElementById("slide-layout-dialog-select");
  select.value = "__proto__";
  h.userClick(h.document.getElementById("btn-slide-layout-ok"));
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("slide-layout-dialog").open, true, "an unknown dialog value is not applied");
  assert.equal(canvas.currentSlide().layout, "sectionHeader");
  select.value = "twoColumn";
  h.userClick(h.document.getElementById("btn-slide-layout-ok"));
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().layout, "twoColumn");
  h.userClick(h.document.querySelector('[data-studio-menu-cmd="studio-undo"]'));
  await flushAsyncTurns(6);
  assert.equal(canvas.currentSlide().layout, "sectionHeader");
  assert.deepEqual(canvas.getElements().map((e) => e.id), [first.id, second.id]);
});

test("PD-941 placeholder roles accept only the engine's roles and survive edit, copy and wire", async () => {
  const h = await openSlide();
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const base = { kind: "textbox", x: 40, y: 40, w: 200, h: 60, text: "자리" };
  for (const role of ["title", "subtitle", "body"]) {
    assert.equal(codec.normalizeSlideElement({ ...base, role }, "16:9", "el-1").role, role);
  }
  for (const role of ["Title", " title", "title ", "outline", "picture", "chart", "table", "__proto__", "constructor", 7, {}, [], true, "title\u0000", "x".repeat(100)]) {
    assert.equal(codec.normalizeSlideElement({ ...base, role }, "16:9", "el-1").role, null, JSON.stringify(role));
  }
  assert.equal(codec.normalizePlaceholderRole("body"), "body");
  assert.equal(codec.normalizePlaceholderRole("Body"), null);
  const el = addTextbox(canvas, { role: "title", text: "처음" });
  canvas.updateElement(el.id, { text: "고친 제목" });
  assert.equal(canvas.getElements()[0].role, "title", "editing keeps the placeholder role");
  const clip = h.host.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
  assert.equal(clip.copySelected(), true);
  assert.equal(clip.pasteClipboard(), true);
  const els = canvas.getElements();
  assert.equal(els.length, 2);
  assert.notEqual(els[1].id, els[0].id);
  assert.deepEqual([els[1].role, els[1].text], ["title", "고친 제목"]);
  const wire = codec.serializeDeckPayload([canvas.currentSlide()], h.document, null);
  assert.equal(wire.slides[0].elements[0].role, "title");
  const hydrated = codec.hydrateDecodedDeck({ images: [], slides: [wire.slides[0]] }, () => ({}));
  assert.deepEqual(hydrated[0].elements.map((e) => e.role), ["title", "title"]);
});

test("PD-941 damaged elements are dropped fail-closed and ids stay unique on add and open", async () => {
  const h = await openSlide("w-slide-layout-pd941-hydrate");
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const tb = (id, role, text) => ({ id, kind: "textbox", x: 20, y: 20, w: 180, h: 60, text, role });
  const hydrated = codec.hydrateDecodedDeck({
    images: [],
    masterElements: [tb("m-1", "title", "하나"), tb("m-1", "body", "둘"), tb("m-2", "bogus", "셋")],
    slides: [{
      title: "",
      bullets: [],
      notes: "",
      elements: [
        tb("dup", "title", "첫째"),
        tb("dup", "body", "둘째"),
        tb("ok", "subtitle", "셋째"),
        { kind: "textbox", x: Infinity, y: 0, w: 100, h: 40, text: "유한하지 않음" },
        null,
      ],
      groups: [{ id: "g", members: ["dup", "ok"] }],
      anims: [{ target: "missing", class: "entrance", effect: "fade" }, { target: "ok", trigger: "gone", class: "entrance", effect: "fade" }],
    }],
  }, () => ({}));
  assert.deepEqual(hydrated[0].elements.map((e) => [e.id, e.role]), [["dup", "title"], ["ok", "subtitle"]]);
  assert.equal(hydrated[0].elements[1].x > 0 && Number.isFinite(hydrated[0].elements[1].x), true);
  assert.deepEqual(hydrated[0].masterElements.map((e) => e.id), ["m-1", "m-2"]);
  assert.equal(hydrated[0].masterElements[1].role, null);
  assert.deepEqual(hydrated[0].anims, []);
  assert.equal(hydrated[0].groups.length, 1);
  const first = addTextbox(canvas, { id: "same", text: "하나" });
  assert.ok(first);
  assert.equal(addTextbox(canvas, { id: "same", text: "둘" }), null, "a duplicate id is refused");
  assert.equal(canvas.getElements().length, 1);
});

test("PD-941 cut and delete prune group and animation references before rendering, and undo restores them", async () => {
  const h = await openSlide("w-slide-layout-pd941-prune");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const run = (name) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
  const a = addTextbox(canvas, { text: "왼쪽" });
  const b = addTextbox(canvas, { x: 200, text: "오른쪽" });
  canvas.setSelectedIds([a.id, b.id]);
  assert.equal(run("group"), true);
  assert.equal(run("anim:entrance:fade"), true);
  const slide = canvas.currentSlide();
  assert.equal(slide.groups.length, 1);
  assert.equal(slide.anims.length, 1);
  assert.equal(slide.anims[0].target, slide.groups[0].id);
  const clip = h.host.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
  assert.equal(clip.cutSelected(), true);
  assert.deepEqual(canvas.getElements(), []);
  assert.deepEqual(slide.groups, []);
  assert.deepEqual(slide.anims, []);
  h.userClick(h.document.querySelector('[data-studio-menu-cmd="studio-undo"]'));
  await flushAsyncTurns(6);
  assert.equal(canvas.getElements().length, 2);
  assert.equal(canvas.currentSlide().groups.length, 1);
  assert.equal(canvas.currentSlide().anims.length, 1);
  canvas.setSelectedIds([canvas.getElements()[0].id]);
  assert.equal(canvas.deleteElement(), true);
  assert.deepEqual(canvas.currentSlide().groups, [], "deleting one member dissolves the group at once");
  const remaining = canvas.getElements()[0].id;
  assert.deepEqual(canvas.currentSlide().anims.map((a) => a.target), [remaining], "the effect follows the surviving member");
});

test("PD-941 slide and deck switches clear selection and stale object clipboard", async () => {
  const h = await openSlide("w-slide-layout-pd941-state");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const deck = h.host.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState;
  const clip = h.host.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
  addTextbox(canvas, { id: "el-1", text: "첫 슬라이드" });
  canvas.selectElement("el-1");
  assert.deepEqual(canvas.getSelectedIds(), ["el-1"]);
  assert.equal(clip.copySelected(), true);
  h.userClick(h.document.getElementById("btn-add-slide"));
  await flushAsyncTurns(4);
  addTextbox(canvas, { id: "el-1", text: "둘째 슬라이드" });
  canvas.selectElement("el-1");
  assert.deepEqual(canvas.getSelectedIds(), ["el-1"]);
  const thumbs = Array.from(h.document.querySelectorAll("#slide-thumb-list .slide-thumb"));
  thumbs[0].click();
  await flushAsyncTurns(4);
  assert.deepEqual(canvas.getSelectedIds(), [], "the same id on the previous slide is not selected");
  // Replace the whole deck with new slide objects that reuse the same element id.
  deck.splice(0, deck.length, {
    title: "새 덱", lower: "", notes: "", layout: "titleAndContent", aspect: "16:9", orientation: "landscape",
    elements: [{ id: "el-1", kind: "textbox", x: 10, y: 10, w: 120, h: 40, text: "새 덱 개체", fontSizePt: 18 }],
  });
  h.host.__CONSORSOFFICE_SLIDE_CANVAS__.render();
  assert.deepEqual(canvas.getSelectedIds(), [], "the new deck starts without the old selection");
  assert.equal(clip.pasteClipboard(), false, "objects copied from the old deck are refused");
  assert.equal(deck[0].elements.length, 1);
  assert.equal(clip.hasClipboard(), false);
  // Objects copied in SLIDE are dropped when the module is left and entered again.
  canvas.selectElement("el-1");
  assert.equal(clip.copySelected(), true);
  assert.equal(clip.hasClipboard(), true);
  switchModule(h.document, "DOC");
  await flushAsyncTurns(4);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(4);
  assert.equal(clip.hasClipboard(), false);
  assert.equal(clip.pasteClipboard(), false);
});

test("PD-941 layout masters, placeholder boxes and state targets reject damaged inputs", async () => {
  const h = await openSlide("w-slide-layout-pd941-rules");
  const parity = h.host.__CONSORSOFFICE_SLIDE_PARITY__;
  const rules = h.host.__CONSORSOFFICE_SLIDE_RESET_RULES__;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  for (const hostile of [
    { titleSizePt: null, bodySizePt: null },
    { titleSizePt: "", bodySizePt: "" },
    { titleSizePt: "36", bodySizePt: "22" },
    { titleSizePt: Infinity, bodySizePt: NaN },
    { titleSizePt: true, bodySizePt: [] },
  ]) assert.equal(parity.normalizeMasterDefaults(hostile), null, JSON.stringify(hostile));
  assert.deepEqual(parity.normalizeMasterDefaults({ titleSizePt: 36, bodySizePt: 22 }), { titleSizePt: 36, bodySizePt: 22 });
  for (const hostile of [
    { majorLatin: 123, minorLatin: "Arial" },
    { majorLatin: "Arial", minorLatin: null },
    { majorLatin: "맑은 고딕", minorLatin: "맑은 고딕" },
  ]) assert.equal(parity.normalizeFontScheme(hostile), null, JSON.stringify(hostile));
  assert.deepEqual(parity.normalizeMasterPlaceholders([]), { title: true, text: true, date: false, slideNumber: false, footer: false });
  const stage = { w: 960, h: 540 };
  for (const [layout, role, nth, st] of [
    ["__proto__", "title", 0, stage],
    ["constructor", "body", 0, stage],
    ["titleAndContent", "outline", 0, stage],
    ["titleAndContent", "title", -1, stage],
    ["titleAndContent", "body", 1.5, stage],
    ["titleAndContent", "title", 0, { w: Infinity, h: 540 }],
    ["titleAndContent", "title", 0, { w: "960", h: 540 }],
    ["titleAndContent", "title", 0, null],
  ]) assert.equal(rules.placeholderRect(layout, role, nth, st), null, `${layout}/${role}/${nth}`);
  assert.ok(Object.isFrozen(rules.LAYOUT_BOXES));
  assert.ok(Object.isFrozen(rules.LAYOUT_BOXES.titleAndContent.title));
  // A media options dialog opened on one slide never applies to an element of the same id on another slide.
  const wav = Uint8Array.from([
    82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0,
    68, 172, 0, 0, 136, 88, 1, 0, 2, 0, 16, 0, 100, 97, 116, 97, 0, 0, 0, 0,
  ]);
  const mediaId = h.host.__CONSORSOFFICE_SLIDE_MEDIA__.register(wav, "wav");
  assert.ok(mediaId);
  canvas.addElement({ id: "shared", kind: "image", x: 20, y: 20, w: 80, h: 80, imageId: "img-x", mime: "image/png", mediaId });
  const oldSlide = canvas.currentSlide();
  const oldEl = oldSlide.elements[0];
  const mediaRun = h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__;
  canvas.selectElement("shared");
  mediaRun("media-opts");
  assert.equal(h.document.getElementById("slide-media-opts-dialog").open, true);
  const target = { ...oldEl };
  assert.equal(target.id, "shared");
  h.userClick(h.document.getElementById("btn-add-slide"));
  await flushAsyncTurns(4);
  canvas.addElement({ id: "shared", kind: "image", x: 30, y: 30, w: 80, h: 80, imageId: "img-x", mime: "image/png", mediaId });
  h.document.getElementById("slide-media-autoplay").checked = true;
  h.userClick(h.document.getElementById("btn-slide-media-opts-ok"));
  await flushAsyncTurns(3);
  assert.equal(canvas.currentSlide().elements[0].mediaOpts, undefined, "the stale dialog target is refused");
});
