import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-405/PD-625: the official Korean help (source 56) only lists 가로·회전·누적 for text direction and has no cross-reference
// dialog page with a 단락 번호 target. Those two labels stay as recorded here; do not replace them with guessed wording.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const select = async (h, range) => {
  h.selection.addRange(range);
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
};

test("unverified 도형 서식 text direction wording is pinned without inventing official words", async () => {
  const h = await createRunHarness([p("본문")]);
  const text = h.blocks[0].firstChild;
  await select(h, rangeOf(text, 0, text, 0));
  await run(h, "insert-textbox");
  const box = h.editor.querySelector(".eo-textbox");
  const inner = box.querySelector("p");
  inner.childNodes.forEach((n) => n.remove?.());
  inner.appendChild(h.document.createTextNode("상자 글"));
  await select(h, rangeOf(inner.firstChild, 0, inner.firstChild, 0));
  await run(h, "format-textbox");
  assert.equal(byId(h, "slide-fmt-dialog").dataset.eoOwner, "doc");
  assert.equal(h.document.querySelector('label[for="slide-fmt-dir"]').textContent.trim(), "텍스트 방향");
  const direction = byId(h, "slide-fmt-dir");
  assert.deepEqual([...direction.querySelectorAll("option")].map((o) => o.value), ["horizontal", "rotate90", "rotate270"]);
  assert.deepEqual([...direction.querySelectorAll("option")].map((o) => o.textContent), ["가로", "모든 텍스트를 90° 회전", "모든 텍스트를 270° 회전"]);
  assert.deepEqual(h.host.__CONSORSOFFICE_DOC_TEXT_BOX_FORMAT__.DIRECTION_LABELS, {
    horizontal: "가로",
    rotate90: "모든 텍스트를 90° 회전",
    rotate270: "모든 텍스트를 270° 회전",
  });
});

test("unverified 상호 참조 단락 번호 wording is pinned and the numbered reference already inserts REF \\r", async () => {
  const h = await createRunHarness([p("참조: ")]);
  const doc = h.document;
  const ol = doc.createElement("ol");
  const li1 = doc.createElement("li");
  li1.appendChild(doc.createTextNode("첫째 항목"));
  const sub = doc.createElement("ol");
  const li11 = doc.createElement("li");
  li11.appendChild(doc.createTextNode("하위 항목"));
  sub.appendChild(li11);
  li1.appendChild(sub);
  const li2 = doc.createElement("li");
  li2.appendChild(doc.createTextNode("둘째 항목"));
  ol.appendChild(li1);
  ol.appendChild(li2);
  h.editor.insertBefore(ol, h.blocks[0]);

  const fields = h.host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
  assert.deepEqual(fields.xrefKinds("numbered"), ["단락 번호", "단락 텍스트", "페이지 번호", "위/아래"]);

  const target = h.blocks[0].firstChild;
  await select(h, rangeOf(target, target.textContent.length, target, target.textContent.length));
  await run(h, "insert-xref");
  const type = byId(h, "doc-xref-type");
  assert.ok([...type.querySelectorAll("option")].some((o) => o.value === "numbered" && o.textContent === "번호가 매겨진 항목"));
  type.value = "numbered";
  type.dispatchEvent({ type: "change", target: type, bubbles: true });
  const kinds = byId(h, "doc-xref-kind");
  assert.deepEqual([...kinds.querySelectorAll("option")].map((o) => o.textContent), ["단락 번호", "단락 텍스트", "페이지 번호", "위/아래"]);

  const items = [...byId(h, "doc-xref-list").querySelectorAll("li")];
  assert.deepEqual(items.map((li) => li.textContent), ["1. 첫째 항목", "1.1. 하위 항목", "2. 둘째 항목"]);
  items[1].dispatchEvent({ type: "click", target: items[1], bubbles: true });
  kinds.value = "0";
  kinds.dispatchEvent({ type: "change", target: kinds, bubbles: true });
  h.userClick(byId(h, "btn-doc-xref-insert"));
  await flushAsyncTurns(6);

  const field = h.editor.querySelector('[data-eo-field-code^="REF"]');
  assert.ok(field, "a REF field is inserted");
  assert.match(field.dataset.eoFieldCode, /^REF _Ref\d+ \\r \\h$/);
  assert.equal(field.textContent, "1.1.");
  assert.equal(ol.querySelectorAll('[data-eo-bookmark-start^="_Ref"]').length, 1);
});

test("the parity rows record the wording verdict and the summary still adds up", () => {
  const parity = readText(path.join(REPO, "docs/parity/doc.md"));
  const xref = parity.split(/\r?\n/).find((line) => line.startsWith("| 삽입 ▸ 링크 | 상호 참조 |"));
  assert.ok(xref, "the cross reference parity row exists");
  assert.match(xref, /\| 같음 \|/);
  assert.match(xref, /PD-405, PD-484, PD-625/);
  assert.match(xref, /단락 번호/);
  assert.match(xref, /계약 시험/);
  const textBox = parity.split(/\r?\n/).find((line) => line.startsWith("| 삽입 ▸ 텍스트 | 텍스트 상자 |"));
  assert.ok(textBox, "the text box parity row exists");
  assert.match(textBox, /\| 같음 \|/);
  assert.match(textBox, /PD-405, PD-474, PD-625/);
  assert.match(textBox, /텍스트 방향/);
  assert.match(textBox, /계약 시험/);
  assert.deepEqual(checkParitySummary(REPO), []);
  assert.match(readText(path.join(REPO, "docs/policy-decisions.md")), /## PD-625: 문서 도형 서식·상호 참조 문구/);
});
