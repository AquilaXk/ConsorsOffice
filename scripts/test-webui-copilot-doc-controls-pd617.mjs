import assert from "node:assert/strict";
import test from "node:test";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { reviewButton } from "./test-support/copilot-accept.mjs";
import { open, answer } from "./test-support/copilot-open.mjs";

// PD-617: a DOC paragraph that holds inline controls (form control, picture, text box, equation, field or note marker) keeps
// the 원문 when the answer is applied as 아래에 삽입. In-place replacement is refused by the proposal verifier and again
// at apply time; the proposal itself still reaches the review so the 아래에 삽입 button is offered.

const FORM = `<p>앞 <span class="eo-form-ctrl" data-eo-form="checkbox" data-eo-form-name="동의" data-eo-form-checked="false" contenteditable="false">☐ 동의</span> 뒤</p>`;
const TABLE = `<table><tbody><tr><td>Q1</td><td>Q2</td></tr><tr><td>Q3</td><td>합계</td></tr></tbody></table>`;
const replaceOne = (index, text) => ({ op: "doc.replace_paragraphs", replacements: [{ index, text }] });
const span = (index, search, replace) => ({ op: "doc.replace_span", index, search, replace });
const buttons = (document) => Array.from(document.querySelectorAll("#copilot-thread .eo-copilot-review-btn")).map((b) => b.textContent.trim());
const press = async (h, action) => {
  h.userClick(reviewButton(h.document, action));
  await flushAsyncTurns(14);
};
const blocks = (editor) => Array.from(editor.children).filter((el) => !el.classList.contains("manuscript-notice"));

async function propose(operations, html) {
  const h = await open({ run: () => answer(operations) });
  h.editor.innerHTML = html;
  await h.send("고쳐 주세요");
  return h;
}

test("DOC verifier refuses in-place replacement of a control paragraph but allows the below-insert proposal and apply", async () => {
  const h = await open({ module: "DOC", run: () => answer([]) });
  h.editor.innerHTML = FORM;
  const docHtml = h.host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
  const verify = (operations, forInsertBelow) => h.host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__("DOC", operations, {
    document: h.document,
    docBlocksOf: docHtml.docBlocksOf,
    buildDocBlockElement: docHtml.buildDocBlockElement,
    forInsertBelow,
  });
  const replacements = [
    replaceOne(0, "새 글"),
    span(0, "앞", "처음"),
    { op: "doc.replace_paragraphs", startIndex: 0, endIndex: 0, blocks: ["새 글"] },
  ];
  for (const op of replacements) {
    const inPlace = await verify([op], false);
    assert.equal(inPlace.ok, false, `${op.op}: in-place replacement of a control paragraph is refused`);
    assert.match(inPlace.issues.join(" "), /개체가 있어 제자리에서 바꿀 수 없습니다/);
    assert.equal((await verify([op], true)).ok, true, `${op.op}: the proposal is kept so 아래에 삽입 can be offered`);
  }
  assert.equal((await verify([{ op: "doc.insert_below", inserts: [{ after: 0, blocks: ["새 글"] }] }], false)).ok, true, "the below insert itself is allowed");
  assert.equal((await verify([replaceOne(0, "새 글")], true)).ok, true);

  h.editor.innerHTML = TABLE;
  assert.equal((await verify([span(0, "Q3", "Q4")], false)).ok, true, "a table cell span replace still passes");
});

test("a form-control paragraph keeps its control on 아래에 삽입 while 수락 refuses to replace it in place", async () => {
  const refused = await propose([replaceOne(0, "새 글")], FORM);
  assert.deepEqual(buttons(refused.document), ["수락", "아래에 삽입", "거절"], "the below choice is offered on the control paragraph");
  await press(refused, "accept");
  assert.match(refused.assistants()[0].textContent, /개체가 있어 제자리에서 바꿀 수 없습니다/);
  assert.equal(blocks(refused.editor).length, 1);
  assert.equal(blocks(refused.editor)[0].querySelector(".eo-form-ctrl")?.textContent, "☐ 동의", "the control paragraph is unchanged after the refusal");

  const below = await propose([replaceOne(0, "새 글")], FORM);
  await press(below, "insert-below");
  const after = blocks(below.editor);
  assert.equal(after.length, 2, "one paragraph was added");
  assert.equal(after[0].querySelector(".eo-form-ctrl")?.textContent, "☐ 동의", "the original paragraph keeps its form control");
  assert.equal(after[0].textContent, "앞 ☐ 동의 뒤");
  assert.equal(after[1].textContent, "새 글");
  assert.equal(after[1].querySelector(".eo-form-ctrl"), null, "the added paragraph is plain text");
  assert.equal(below.assistants()[0].querySelector(".eo-copilot-undo-btn") !== null, true, "the insert is one undo step");
  below.userClick(below.assistants()[0].querySelector(".eo-copilot-undo-btn"));
  await flushAsyncTurns(12);
  assert.equal(blocks(below.editor).length, 1);
  assert.equal(blocks(below.editor)[0].querySelector(".eo-form-ctrl")?.textContent, "☐ 동의");
});

test("a span replace on a control paragraph is offered only as 아래에 삽입 and leaves the control paragraph whole", async () => {
  const refused = await propose([span(0, "앞", "처음")], FORM);
  assert.deepEqual(buttons(refused.document), ["수락", "아래에 삽입", "거절"]);
  await press(refused, "accept");
  assert.match(refused.assistants()[0].textContent, /개체가 있어 제자리에서 바꿀 수 없습니다/);
  assert.equal(blocks(refused.editor)[0].firstChild.textContent, "앞 ", "the text was not replaced in place");

  const below = await propose([span(0, "앞", "처음")], FORM);
  await press(below, "insert-below");
  const after = blocks(below.editor);
  assert.equal(after.length, 2);
  assert.equal(after[0].querySelector(".eo-form-ctrl")?.textContent, "☐ 동의");
  assert.equal(after[1].textContent, "처음 ☐ 동의 뒤");
});

test("pictures, text boxes, equations and fields count as controls while plain text and table blocks do not", async () => {
  const h = await open({ module: "DOC", run: () => answer([]) });
  const docHtml = h.host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
  const cases = [
    ["plain paragraph", "<p>보통 글</p>", false],
    ["form control", FORM, true],
    ["picture", `<p>앞<img class="doc-inline-image" data-eo-image-id="img1" contenteditable="false">뒤</p>`, true],
    ["text box", `<p>앞<span class="eo-textbox" contenteditable="true">상자</span>뒤</p>`, true],
    ["equation", `<p>앞<span class="eo-math" contenteditable="false">x</span>뒤</p>`, true],
    ["field", `<p>앞<span class="eo-field-code" contenteditable="false" data-eo-field-code="DATE">날짜</span>뒤</p>`, true],
    ["table", TABLE, false],
  ];
  for (const [label, html, expected] of cases) {
    h.editor.innerHTML = html;
    const block = docHtml.docBlocksOf(h.editor)[0];
    assert.equal(docHtml.blockHasControls(block), expected, label);
  }
});
