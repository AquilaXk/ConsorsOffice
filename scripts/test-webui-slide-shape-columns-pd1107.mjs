import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";

// PD-1107: the 열 section of 도형 서식 edits text columns (number and gap) through the existing 열 dialog,
// applies them with the dialog's 확인 as one undo step and keeps the rendered columns in step.

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-slide-shape-columns-pd1107" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

const $ = (h, id) => h.document.getElementById(id);
const runAct = (h, name) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
const undo = async (h) => {
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(6);
};
const element = (h, id) => h.host.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((e) => e.id === id);

test("도형 서식 열 section shows the current columns, opens the 열 dialog and applies the gap in centimetres", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const box = canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 300, h: 120, text: "첫째 열 둘째 열" });
  canvas.selectElement(box.id);
  runAct(h, "format-shape");
  assert.equal($(h, "slide-fmt-dialog").open, true);
  assert.equal($(h, "slide-fmt-textcols-section").hidden, false);
  assert.equal($(h, "slide-fmt-textcols-summary").value, "한 열");

  h.userClick($(h, "btn-slide-fmt-textcols-edit"));
  assert.equal($(h, "slide-cols-dialog").open, true);
  assert.equal($(h, "slide-cols-number").value, "1");
  assert.equal($(h, "slide-cols-spacing").value, "1.27", "the default gap is the existing half-inch default");

  $(h, "slide-cols-dialog").querySelector("[data-dialog-close]").click();
  await flushAsyncTurns(2);
  assert.equal($(h, "slide-cols-dialog").open, false);
  assert.equal($(h, "slide-fmt-dialog").open, true, "closing 열 returns to 도형 서식");
  assert.equal(element(h, box.id).textCols, undefined, "nothing changed yet");

  h.userClick($(h, "btn-slide-fmt-textcols-edit"));
  $(h, "slide-cols-number").value = "2";
  $(h, "slide-cols-spacing").value = "7.5";
  h.userClick($(h, "btn-slide-cols-ok"));
  assert.equal($(h, "slide-cols-dialog").open, true, "a gap outside 0~7.05cm keeps the 열 dialog open");
  assert.match($(h, "slide-cols-status").textContent, /0~7\.05cm/);
  assert.equal($(h, "slide-fmt-dialog").open, true);

  $(h, "slide-cols-number").value = "3";
  $(h, "slide-cols-spacing").value = "2";
  h.userClick($(h, "btn-slide-cols-ok"));
  assert.equal($(h, "slide-cols-dialog").open, false);
  assert.equal($(h, "slide-fmt-dialog").open, true);
  assert.equal($(h, "slide-fmt-textcols-summary").value, "3열, 2 cm");
  assert.equal(element(h, box.id).textCols, undefined, "the columns are pending until 도형 서식 확인");
  assert.equal(h.document.querySelector(`[data-element-id="${box.id}"] .slide-el-textbox`).style.columnCount, "");

  h.userClick($(h, "btn-slide-fmt-ok"));
  await flushAsyncTurns(6);
  assert.equal($(h, "slide-fmt-dialog").open, false);
  assert.deepEqual(element(h, box.id).textCols, { count: 3, spacingCpt: 5669 });
  const rendered = h.document.querySelector(`[data-element-id="${box.id}"] .slide-el-textbox`);
  assert.equal(rendered.style.columnCount, "3");
  assert.match(rendered.style.columnGap, /cqw$/);

  runAct(h, "format-shape");
  assert.equal($(h, "slide-fmt-textcols-summary").value, "3열, 2 cm", "reopening shows the saved columns");
  h.userClick($(h, "btn-slide-fmt-textcols-edit"));
  assert.equal($(h, "slide-cols-number").value, "3");
  assert.equal($(h, "slide-cols-spacing").value, "2");
  $(h, "slide-cols-number").value = "1";
  h.userClick($(h, "btn-slide-cols-ok"));
  assert.equal($(h, "slide-fmt-textcols-summary").value, "한 열");
  h.userClick($(h, "btn-slide-fmt-ok"));
  await flushAsyncTurns(6);
  assert.equal(element(h, box.id).textCols, undefined, "한 열 takes the columns off");

  await undo(h);
  assert.deepEqual(element(h, box.id).textCols, { count: 3, spacingCpt: 5669 }, "one undo restores the removed columns");
  await undo(h);
  assert.equal(element(h, box.id).textCols, undefined, "a second undo restores the state before the format dialog");
});

test("도형 서식 columns apply to every selected text box and shape in one undo step, and pictures have no 열 section", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const text = canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 300, h: 120, text: "상자" });
  const shape = canvas.addElement({ kind: "shape", shapeType: "rect", x: 40, y: 200, w: 300, h: 120, text: "도형" });
  canvas.setSelectedIds([shape.id, text.id]);
  assert.equal(canvas.getSelectedElement().id, text.id, "the text box is the primary element");
  runAct(h, "format-shape");
  h.userClick($(h, "btn-slide-fmt-textcols-edit"));
  $(h, "slide-cols-number").value = "2";
  $(h, "slide-cols-spacing").value = "1.5";
  h.userClick($(h, "btn-slide-cols-ok"));
  h.userClick($(h, "btn-slide-fmt-ok"));
  await flushAsyncTurns(6);
  const expected = { count: 2, spacingCpt: 4252 };
  assert.deepEqual([element(h, text.id).textCols, element(h, shape.id).textCols], [expected, expected]);
  assert.equal(h.document.querySelector(`[data-element-id="${text.id}"] .slide-el-textbox`).style.columnCount, "2");
  assert.equal(h.document.querySelector(`[data-element-id="${shape.id}"] .slide-el-shape-text`).style.columnCount, "2");
  await undo(h);
  assert.deepEqual([element(h, text.id).textCols, element(h, shape.id).textCols], [undefined, undefined], "the whole multi-selection change is one undo step");

  const image = canvas.addElement({ kind: "image", x: 40, y: 340, w: 40, h: 40, data: PNG_1X1, alt: "그림" });
  canvas.selectElement(image.id);
  runAct(h, "format-shape");
  assert.equal($(h, "slide-fmt-textcols-section").hidden, true, "a picture has no text columns");
});

test("cancelling 도형 서식 leaves the current columns and its undo history untouched", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const box = canvas.addElement({ kind: "shape", shapeType: "ellipse", x: 40, y: 40, w: 300, h: 120, text: "도형" });
  canvas.selectElement(box.id);
  runAct(h, "format-shape");
  h.userClick($(h, "btn-slide-fmt-textcols-edit"));
  $(h, "slide-cols-number").value = "4";
  $(h, "slide-cols-spacing").value = "1";
  h.userClick($(h, "btn-slide-cols-ok"));
  assert.equal($(h, "slide-fmt-textcols-summary").value, "4열, 1 cm");
  $(h, "slide-fmt-dialog").querySelector("[data-dialog-close]").click();
  await flushAsyncTurns(2);
  assert.equal(element(h, box.id).textCols, undefined);
  runAct(h, "format-shape");
  assert.equal($(h, "slide-fmt-textcols-summary").value, "한 열", "the next open starts from the element, not the cancelled dialog");
});
