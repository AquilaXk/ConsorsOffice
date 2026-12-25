import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};

function makeShape(id, leftPx, topPx, extra = {}) {
  const fromCol = Math.floor(leftPx / 72), fromRow = Math.floor(topPx / 22);
  const toCol = Math.floor((leftPx + 120) / 72), toRow = Math.floor((topPx + 60) / 22);
  return {
    id, name: "도형 " + id, kind: "rect", text: id, fill: "#D9E1F2", stroke: "#4472C4", strokeWidthPt: 1.25,
    textColor: "#1F2937", fontSizePt: 11, bold: false, italic: false,
    anchor: { fromCol, fromRow, colOffEmu: 0, rowOffEmu: 0, toCol, toRow, toColOffEmu: 0, toRowOffEmu: 0, leftPx, topPx, widthPx: 120, heightPx: 60, editAs: "twoCell" },
    ...extra,
  };
}

test("DOC: a text box inserted inside an inline run stays a child of its paragraph and saves", async () => {
  const h = await createRunHarness([p("가나다")]);
  const para = h.editor.firstChild;
  const raw = para.firstChild;
  const span = h.document.createElement("span");
  span.className = "eo-run";
  span.dataset.eoBold = "true";
  para.insertBefore(span, raw);
  span.appendChild(raw);
  h.selection.addRange(rangeOf(raw, 1, raw, 1));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(8);
  await run(h, "insert-textbox");
  const box = h.editor.querySelector(".eo-textbox");
  assert.ok(box);
  assert.equal(box.parentNode, para, "the box is a block child of the paragraph, not inside the run span");
  const saved = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].textBoxes?.length, 1, "the saved paragraph keeps the box");
  assert.equal(saved[0].runs.map((r) => r.text).join(""), "가나다", "the text around the box is kept");
});

test("DOC: text box options and stored sizes are validated fail-closed", async () => {
  const h = await createRunHarness([p("본문")]);
  const api = h.host.__CONSORSOFFICE_DOC_TEXT_BOX__;
  const env = { document: h.document, editor: h.editor, runs: h.host.__CONSORSOFFICE_DOC_RUNS_UI__ };
  h.selection.addRange(rangeOf(h.editor.firstChild.firstChild, 0, h.editor.firstChild.firstChild, 0));
  for (const bad of [
    { widthEmu: Number.NaN }, { widthEmu: Infinity }, { widthEmu: 5 }, { heightEmu: 999999999 },
    { widthEmu: "100000" }, { border: "yes" }, { fill: "not a function" }, { range: {} },
  ]) {
    assert.equal(api.insertBox(env, bad), false, JSON.stringify(bad));
    assert.equal(h.editor.querySelector(".eo-textbox"), null);
  }
  assert.equal(api.insertBox(env, null), false);
  assert.equal(api.insertBox(env, { widthEmu: api.MIN_BOX_EMU, heightEmu: api.MAX_BOX_EMU }), true);
  const box = h.editor.querySelector(".eo-textbox");
  assert.ok(box);

  const fmt = h.host.__CONSORSOFFICE_DOC_TEXT_BOX_FORMAT__;
  const kept = [box.dataset.eoTbW, box.dataset.eoTbH, box.style.width, box.style.height];
  box.style.width = "bogus";
  box.style.height = "";
  fmt.commitSizes(h.editor, h.runs);
  assert.deepEqual([box.style.width, box.style.height], [Math.round(Number(kept[0]) / 9525) + "px", Math.round(Number(kept[1]) / 9525) + "px"], "an invalid style size goes back to the kept size");
  box.dataset.eoTbW = "not-a-number";
  box.style.width = "300px";
  fmt.commitSizes(h.editor, h.runs);
  assert.equal(box.style.width, "300px", "a box with a corrupt kept size is not rewritten with NaN");
  assert.equal(box.dataset.eoTbW, "not-a-number");
});

test("DOC: a format dialog whose box is gone or whose module changed changes nothing", async () => {
  const h = await createRunHarness([p("본문")]);
  const raw = h.editor.firstChild.firstChild;
  h.selection.addRange(rangeOf(raw, 0, raw, 0));
  await run(h, "insert-textbox");
  const box = h.editor.querySelector(".eo-textbox");
  const inner = box.querySelector("p");
  const text = h.document.createTextNode("상자");
  inner.replaceChildren(text);
  h.selection.addRange(rangeOf(text, 0, text, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(8);
  await run(h, "format-textbox");
  assert.equal(byId(h, "slide-fmt-dialog").open, true);
  box.remove();
  byId(h, "slide-fmt-fill-mode").value = "solid";
  byId(h, "slide-fmt-fill").value = "#112233";
  h.userClick(byId(h, "btn-slide-fmt-ok"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "slide-fmt-dialog").open, false, "the stale dialog closes without applying");
  assert.equal(box.dataset.eoTbFill, undefined);
});

test("SHEET: shapes, charts and images reject corrupt values and duplicate ids fail-closed", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-tb-contract-sheet" });
  await flushAsyncTurns(10);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const badShape = (extra) => ({ ...makeShape("s1", 20, 20), ...extra });
  const rejects = [
    [badShape({ kind: "evil" }), /도형 종류/],
    [badShape({ id: "   " }), /도형 id/],
    [badShape({ id: 7 }), /도형 id/],
    [badShape({ id: "x".repeat(129) }), /도형 id/],
    [badShape({ fill: "red" }), /색상/],
    [badShape({ fill: 7 }), /문자열/],
    [badShape({ fontSizePt: 0 }), /글꼴/],
    [badShape({ fontSizePt: 145 }), /글꼴/],
    [badShape({ fontSizePt: Number.NaN }), /글꼴/],
    [badShape({ fontSizePt: Infinity }), /글꼴/],
    [badShape({ fontSizePt: "12" }), /글꼴/],
    [badShape({ strokeWidthPt: -1 }), /선 두께/],
    [badShape({ strokeWidthPt: 101 }), /선 두께/],
    [badShape({ strokeWidthPt: Number.NaN }), /선 두께/],
    [badShape({ rot: 360 }), /회전/],
    [badShape({ rot: -1 }), /회전/],
    [badShape({ rot: Number.NaN }), /회전/],
    [badShape({ bold: "yes" }), /불리언/],
    [badShape({ text: "가".repeat(3000) }), /텍스트 길이/],
    [badShape({ gradient: { from: "none", to: "#FFFFFF" } }), /그라데이션/],
    [badShape({ gradient: { from: "#FFFFFF", to: "#000000", angleDeg: 360 } }), /그라데이션/],
    [[badShape({}), badShape({})], /중복된 도형/],
  ];
  for (const [value, pattern] of rejects) {
    assert.throws(() => layout.setShapes("Sheet1", Array.isArray(value) ? value : [value]), pattern, JSON.stringify(value).slice(0, 80));
  }
  assert.equal(layout.shapesOf("Sheet1").length, 0);
  layout.setShapes("Sheet1", [{ ...makeShape("s1", 20, 20), kind: "textBox", fill: "#FFFFFF", text: "상자" }]);
  assert.equal(layout.shapesOf("Sheet1")[0].kind, "textBox");
  assert.equal(layout.shapesOf("Sheet1")[0].fill, "#FFFFFF");
  layout.setShapes("Sheet1", [makeShape("s1", 20, 20)]);
  assert.equal(layout.shapesOf("Sheet1")[0].fill, "#D9E1F2");

  const chart = { id: "c1", chartType: "column", title: "t", dataRange: "A1:B2", series: [] };
  assert.throws(() => layout.setCharts("Sheet1", [{ ...chart, id: "  " }]), /차트 id/);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP8z8AAAAMBAQD3A0FDAAAAAElFTkSuQmCC";
  const image = { id: "p1", name: "그림", alt: "", mime: "image/png", data: png };
  assert.throws(() => layout.setImages("Sheet1", [image, { ...image }]), /중복된 그림/);
  assert.throws(() => layout.setImages("Sheet1", [{ ...image, id: " " }]), /그림 id/);
});

test("SHEET: objectArrange dead references fail closed and floating updates are atomic", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-tb-contract-arrange" });
  await flushAsyncTurns(10);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  layout.setShapes("Sheet1", [makeShape("s1", 20, 20), makeShape("s2", 200, 20)]);
  assert.throws(() => layout.setObjectArrange("Sheet1", { order: ["ghost"] }), /없는 개체/);
  assert.throws(() => layout.setObjectArrange("Sheet1", { hiddenIds: ["ghost"] }), /없는 개체/);
  assert.throws(() => layout.setObjectArrange("Sheet1", { transforms: { ghost: { rot: 90, flipH: false, flipV: false } } }), /없는 개체/);
  assert.throws(() => layout.setObjectArrange("Sheet1", { groups: [{ id: "g1", members: ["s1", "ghost"] }] }), /없는 구성원/);
  assert.throws(() => layout.setObjectArrange("Sheet1", { groups: [{ id: "s1", members: ["s2"] }] }), /겹칩니다/);
  assert.equal(layout.objectArrangeOf("Sheet1"), null, "a refused arrange leaves the old one");
  layout.setObjectArrange("Sheet1", { order: ["s1", "s2"], hiddenIds: ["s2"], groups: [{ id: "g1", members: ["s1", "s2"] }] });
  assert.deepEqual(layout.objectArrangeOf("Sheet1").order, ["s1", "s2"]);

  assert.throws(
    () => layout.setFloatingObjects("Sheet1", { shapes: [makeShape("s3", 40, 40)], objectArrange: { order: ["ghost"] } }),
    /없는 개체/,
  );
  assert.deepEqual(layout.shapesOf("Sheet1").map((s) => s.id), ["s1", "s2"], "the shape list is not half-updated");
  assert.deepEqual(layout.objectArrangeOf("Sheet1").order, ["s1", "s2"]);
  layout.setShapes("Sheet1", [makeShape("s2", 200, 20), makeShape("s3", 400, 20)]);
  assert.deepEqual(layout.objectArrangeOf("Sheet1").order, ["s2"], "an order entry for a removed shape is pruned");
  assert.deepEqual(layout.objectArrangeOf("Sheet1").hiddenIds, ["s2"]);
  assert.equal(layout.objectArrangeOf("Sheet1").groups, undefined, "a group that lost its second member dissolves");
  layout.setObjectArrange("Sheet1", { order: ["s2", "s3"] });
  assert.throws(
    () => layout.replaceAll({ Sheet1: { shapes: [makeShape("s1", 20, 20)], objectArrange: { order: ["ghost"] } } }),
    /없는 개체/,
  );
  assert.equal(layout.shapesOf("Sheet1").length, 2, "a refused replaceAll changes nothing");
});

test("SHEET: shape selection and dialog target do not follow a sheet switch", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-tb-contract-sheet-switch" });
  await flushAsyncTurns(10);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const shapes = h.host.__CONSORSOFFICE_SHEET_SHAPES__;
  h.userClick(byId(h, "btn-add-sheet-tab"));
  await flushAsyncTurns(10);
  const tabs = [...h.document.querySelectorAll("#sheet-tab-bar .sheet-tab-btn[data-sheet-tab]")].map((b) => b.dataset.sheetTab);
  assert.equal(tabs.length, 2, tabs.join(","));
  const [a, b] = tabs;
  layout.setShapes(a, [makeShape("shape-1", 20, 20, { text: "A 상자" })]);
  layout.setShapes(b, [makeShape("shape-1", 20, 20, { text: "B 상자" })]);
  const clickTab = async (name) => {
    h.userClick(h.document.querySelector(`#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="${name}"]`));
    await flushAsyncTurns(12);
  };
  await clickTab(a);
  shapes.syncLayer();
  assert.equal(shapes.openShapeDialog("shape-1", null), true);
  byId(h, "sheet-shape-text").value = "바뀐 A";
  h.userClick(byId(h, "btn-sheet-shape-apply"));
  await flushAsyncTurns(12);
  assert.equal(layout.shapesOf(a)[0].text, "바뀐 A");
  shapes.syncLayer();
  assert.equal(shapes.getSelectedShapeId(), "shape-1");
  assert.equal(shapes.openShapeDialog("shape-1", null), true);
  assert.equal(shapes.openShapeDialog("ghost", null), false, "a missing target id does not open a new shape dialog");
  await clickTab(b);
  assert.equal(shapes.getSelectedShapeId(), null, "selection from the previous sheet is cleared");
  assert.equal(layout.shapesOf(b)[0].text, "B 상자");
  byId(h, "sheet-shape-text").value = "바뀐 B";
  h.userClick(byId(h, "btn-sheet-shape-apply"));
  await flushAsyncTurns(12);
  assert.equal(layout.shapesOf(b)[0].text, "B 상자", "the old sheet's dialog does not edit the new sheet");
  assert.equal(layout.shapesOf(a)[0].text, "바뀐 A");
  assert.equal(layout.shapesOf(b).length, 1, "it does not insert into the new sheet either");
});

async function openSlide(options = {}) {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-tb-contract-slide", ...options });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

test("SLIDE: duplicate ids, invalid roles and late link targets fail closed and slide switches clear selection", async () => {
  const h = await openSlide();
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const fx = h.host.__CONSORSOFFICE_SLIDE_FX__;
  for (const role of ["__proto__", "constructor", "center", 7, {}, "none", ""]) {
    assert.equal(codec.normalizeSlideElement({ kind: "textbox", text: "x", role }, "16:9", "t", "landscape").role, null, String(role));
  }
  assert.equal(codec.normalizeSlideElement({ kind: "textbox", text: "x", role: " body " }, "16:9", "t", "landscape").role, null, "roles are exact engine tokens");
  assert.equal(fx.normalize({ textAnchor: "center" }, "textbox").textAnchor, undefined);

  const hydrated = codec.hydrateDecodedDeck({
    slides: [{ elements: [
      { id: "dup", kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "첫째" },
      { id: "dup", kind: "textbox", x: 40, y: 160, w: 200, h: 80, text: "둘째" },
    ] }],
  }, () => ({}));
  assert.deepEqual(hydrated[0].elements.map((e) => [e.id, e.text]), [["dup", "첫째"]]);

  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const first = canvas.addElement({ id: "t1", kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "하나" });
  assert.ok(first);
  assert.equal(canvas.addElement({ id: "t1", kind: "textbox", x: 40, y: 160, w: 200, h: 80, text: "둘" }), null);
  assert.equal(canvas.getElements().length, 1);

  h.userClick(byId(h, "btn-add-slide"));
  await flushAsyncTurns(8);
  const second = canvas.addElement({ id: "t1", kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "둘째 슬라이드" });
  assert.ok(second);
  h.userClick(h.document.querySelectorAll("#slide-thumb-list .slide-thumb")[0]);
  await flushAsyncTurns(8);
  canvas.selectElement("t1");
  assert.deepEqual(canvas.getSelectedIds(), ["t1"]);
  h.userClick(h.document.querySelectorAll("#slide-thumb-list .slide-thumb")[1]);
  await flushAsyncTurns(8);
  assert.deepEqual(canvas.getSelectedIds(), [], "a selection on the previous slide is not applied to the same id on the next slide");

  const clip = h.host.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
  canvas.selectElement("t1");
  assert.equal(clip.copySelected(), true);
  assert.equal(clip.pasteClipboard(), true);
  assert.equal(canvas.getElements().length, 2);
  assert.notEqual(canvas.getElements()[1].id, "t1");
  assert.equal(canvas.getElements()[1].text, "둘째 슬라이드");
});

test("SLIDE: a link dialog opened on one slide does not write into another slide", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ id: "t1", kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "원본" });
  canvas.selectElement("t1");
  h.userClick(byId(h, "btn-add-slide"));
  await flushAsyncTurns(8);
  canvas.addElement({ id: "t1", kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "다른 슬라이드" });
  h.userClick(h.document.querySelector('#menu-bar [data-slide-act="insert-link"]'));
  await flushAsyncTurns(6);
  const dialog = byId(h, "doc-link-dialog");
  if (!dialog.open) return;
  canvas.setSelectedIds(["t1"]);
  h.userClick(h.document.querySelector('#menu-bar [data-slide-act="insert-link"]'));
  await flushAsyncTurns(6);
  assert.equal(dialog.open, true);
  byId(h, "doc-link-address").value = "https://example.org/a";
  h.userClick(byId(h, "btn-doc-link-apply"));
  assert.equal(dialog.open, false);
  assert.match(canvas.getElements()[0].text, /https:\/\/example\.org\/a/);
  // Open again on this slide, switch to the first slide while the dialog stays open, and apply.
  h.userClick(h.document.querySelector('#menu-bar [data-slide-act="insert-link"]'));
  await flushAsyncTurns(6);
  byId(h, "doc-link-address").value = "https://example.org/b";
  h.userClick(h.document.querySelectorAll("#slide-thumb-list .slide-thumb")[0]);
  await flushAsyncTurns(8);
  const before = canvas.getElements()[0].text;
  byId(h, "btn-doc-link-apply").click?.();
  h.userClick(byId(h, "btn-doc-link-apply"));
  assert.equal(dialog.open, true, "stale slide target keeps the dialog open");
  assert.equal(canvas.getElements()[0].text, before, "nothing is written to the other slide");
});

test("SLIDE: opening another deck clears the slide clipboard while the document node copy stays valid", async () => {
  const h = await openSlide({ confirm: () => true });
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const clip = h.host.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
  canvas.addElement({ id: "t1", kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "복사" });
  canvas.selectElement("t1");
  assert.equal(clip.copySelected(), true);
  assert.equal(clip.hasClipboard(), true);
  const payload = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__.serializeDeckPayload([{
    title: "새 덱", bullets: [], notes: "", layout: "blank", transition: "none", elements: [],
  }], h.document, null);
  await pickFile(h.document, makeFixtureFile("새 덱.pptx", payload));
  await flushAsyncTurns(12);
  assert.equal(clip.hasClipboard(), false, "the old deck's object clipboard is not carried across files");
});
