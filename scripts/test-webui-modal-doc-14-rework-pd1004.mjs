import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1004: modal-doc-14 rework aligned to the reference app's structure, Korean terminology and live behavior:
//  1) doc-style-edit-dialog: 2-row formatting toolbar (11 existing icons + 3 line-spacing presets), multi-line preview,
//     live summary box, gallery visibility option (`qFormat`), and working `서식(O)` dropdown (`글꼴(F)…`/`단락(P)…`).
//  2) doc-toc-dialog: live Print/Web previews, right-align page numbers, 4 tab leaders, hyperlinks toggle, 7 formats,
//     1..6 level stepper, and official labels (`수준 표시(L):`, `탭 채움선(B):`, `서식(T):`).
//  3) doc-field-dialog: 3-column layout (`범주(C):` combo + field list, `필드 속성`, `필드 옵션`), `업데이트 시 서식 유지(P)`
//     (`\* MERGEFORMAT`), and working `필드 코드(O)` / `코드 숨기기(H)` toggle.
//  4) doc-toc-update-dialog: fixed spacing ("목차를 업데이트합니다.").

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(10);
};

test("PD-1004 style edit dialog wires formatting toolbar, preview, summary, qFormat and 서식(O) menu", async () => {
  const h = await createRunHarness([p("가나다라")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 2));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);
  const dlg = byId(h, "doc-style-edit-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "doc-st-title").textContent, "서식에서 새 스타일 만들기");
  // Existing 11 icons from icons.js are rendered inside the formatting toolbar; line-spacing uses text presets.
  assert.equal(dlg.querySelectorAll(".doc-st-fmt-icon[data-icon]").length, 11);
  assert.deepEqual(
    Array.from(dlg.querySelectorAll("[data-st-line-preset]"), (b) => b.textContent.trim()),
    ["1.0", "1.5", "2.0"]
  );
  // Click alignment, line spacing, paragraph spacing, indent toolbar buttons and check live state + summary + preview.
  dlg.querySelector('[data-st-align="center"]').click();
  assert.equal(byId(h, "doc-st-align").value, "center");
  assert.equal(byId(h, "doc-st-preview").style.textAlign, "center");
  dlg.querySelector('[data-st-line-preset="150"]').click();
  assert.equal(byId(h, "doc-st-line").value, "150");
  dlg.querySelector('[data-st-para-step="6"]').click();
  assert.equal(byId(h, "doc-st-after").value, "6");
  dlg.querySelector('[data-st-indent-step="5"]').click();
  assert.equal(byId(h, "doc-st-left").value, "5.0");
  const summaryText = byId(h, "doc-st-summary").textContent;
  assert.match(summaryText, /맞춤: 가운데/);
  assert.match(summaryText, /줄 간격: 150%/);
  assert.match(summaryText, /단락 뒤: 6pt/);
  assert.match(summaryText, /왼쪽 들여쓰기: 5\.0mm/);

  // 서식(O) dropdown opens and toggles the detailed paragraph panel.
  assert.equal(byId(h, "doc-st-para-panel").hidden, true);
  byId(h, "btn-doc-st-format").click();
  assert.equal(byId(h, "doc-st-format-menu").hidden, false);
  dlg.querySelector('[data-st-format-action="paragraph"]').click();
  assert.equal(byId(h, "doc-st-format-menu").hidden, true);
  assert.equal(byId(h, "doc-st-para-panel").hidden, false);

  // Unchecking 스타일 갤러리에 추가(Q) hides the created custom style from the gallery tiles while keeping it in the list.
  byId(h, "doc-st-name").value = "숨김스타일";
  byId(h, "doc-st-qformat").checked = false;
  fire(byId(h, "doc-st-qformat"));
  assert.match(byId(h, "doc-st-summary").textContent, /스타일 갤러리에서 숨김/);
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);
  const saved = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor).find((s) => s.name === "숨김스타일");
  assert.equal(saved?.qFormat, false);
  assert.equal(h.document.querySelector('#doc-styles-gallery [data-style-name="숨김스타일"]'), null);
  assert.ok(Array.from(byId(h, "doc-styles-list").querySelectorAll("option")).some((o) => o.value === "숨김스타일"));
});

test("PD-1004 TOC dialog renders live Print/Web previews and wires right-align, leader, hyperlinks and format", async () => {
  const h = await createRunHarness([
    { tag: "h1", children: ["장 1"] },
    { tag: "h2", children: ["절 1"] },
    { tag: "h3", children: ["항 1"] },
    { tag: "h4", children: ["세항 1"] },
  ]);
  h.host.__CONSORSOFFICE_DOC_PAGES__ = {
    isActive: () => true,
    layoutNow() {},
    pageCount: () => 2,
    headingPages: () => Array.from(h.editor.querySelectorAll("h1,h2,h3,h4")).map((el, i) => ({ el, page: i + 1 })),
    pageOf: () => 1,
  };
  await run(h, "doc-mod-toc");
  const dlg = byId(h, "doc-toc-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "doc-toc-print-preview").querySelectorAll(".doc-toc-pv-row").length, 3);
  assert.equal(byId(h, "doc-toc-web-preview").querySelectorAll(".doc-toc-pv-link").length, 3);

  byId(h, "doc-toc-levels").value = "4";
  fire(byId(h, "doc-toc-levels"), "input");
  assert.equal(byId(h, "doc-toc-print-preview").querySelectorAll(".doc-toc-pv-row").length, 4);

  byId(h, "doc-toc-right").checked = false;
  fire(byId(h, "doc-toc-right"));
  assert.equal(byId(h, "doc-toc-fill").disabled, true);
  byId(h, "doc-toc-right").checked = true;
  fire(byId(h, "doc-toc-right"));
  assert.equal(byId(h, "doc-toc-fill").disabled, false);

  byId(h, "doc-toc-fill").value = "hyphen";
  fire(byId(h, "doc-toc-fill"));
  assert.equal(byId(h, "doc-toc-print-preview").querySelector(".doc-toc-pv-leader")?.dataset.leader, "hyphen");

  byId(h, "doc-toc-hyperlinks").checked = false;
  fire(byId(h, "doc-toc-hyperlinks"));
  assert.equal(byId(h, "doc-toc-web-preview").querySelectorAll(".doc-toc-pv-link").length, 0);

  byId(h, "doc-toc-format").value = "formal";
  fire(byId(h, "doc-toc-format"));
  assert.equal(byId(h, "doc-toc-print-preview").dataset.tocFormat, "formal");

  h.userClick(byId(h, "btn-doc-toc-apply"));
  await flushAsyncTurns(10);
  const nav = h.editor.querySelector("nav.eo-doc-toc");
  assert.ok(nav);
  assert.equal(nav.dataset.tocLevels, "4");
  assert.equal(nav.dataset.tocLeader, "hyphen");
  assert.equal(nav.dataset.tocHyperlinks, "false");
  assert.equal(nav.dataset.tocFormat, "formal");
  assert.equal(nav.querySelectorAll("p[data-eo-toc] a").length, 0, "hyperlinks disabled renders spans, not links");
  assert.equal(nav.querySelectorAll("p[data-eo-toc] span.eo-toc-entry-text").length, 4);
});

test("PD-1004 field dialog wires 3-column options, preserve-format switch and field-codes toggle", async () => {
  const h = await createRunHarness([p("본문 텍스트")]);
  const doc = h.document;
  const start = doc.createElement("span");
  start.dataset.eoBookmarkStart = "대상";
  const end = doc.createElement("span");
  end.dataset.eoBookmarkEnd = "대상";
  h.blocks[0].appendChild(start);
  h.blocks[0].appendChild(end);
  h.selection.addRange(rangeOf(h.blocks[0].firstChild, 2, h.blocks[0].firstChild, 2));
  doc.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "insert-field");

  const dlg = byId(h, "doc-field-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "doc-fld-category").tagName, "SELECT");
  assert.equal(byId(h, "doc-fld-normal-panes").hidden, false);
  assert.equal(byId(h, "doc-fld-code-pane").hidden, true);
  assert.equal(byId(h, "doc-fld-preserve-format").checked, true);

  // Switch to 참조 -> Ref and toggle relative position option in column 3.
  byId(h, "doc-fld-category").value = "3";
  fire(byId(h, "doc-fld-category"));
  byId(h, "doc-fld-rel-pos").checked = true;
  fire(byId(h, "doc-fld-rel-pos"));
  assert.equal(byId(h, "doc-fld-code").value, "REF 대상 \\h \\p \\* MERGEFORMAT");

  // Uncheck preserve formatting -> removes \* MERGEFORMAT.
  byId(h, "doc-fld-preserve-format").checked = false;
  fire(byId(h, "doc-fld-preserve-format"));
  assert.equal(byId(h, "doc-fld-code").value, "REF 대상 \\h \\p");

  // Toggle Field Codes button switches normal panes and advanced code pane.
  byId(h, "btn-doc-fld-codes").click();
  assert.equal(byId(h, "doc-fld-normal-panes").hidden, true);
  assert.equal(byId(h, "doc-fld-code-pane").hidden, false);
  assert.equal(byId(h, "btn-doc-fld-codes").textContent.trim(), "코드 숨기기(H)");
  byId(h, "btn-doc-fld-codes").click();
  assert.equal(byId(h, "doc-fld-normal-panes").hidden, false);
  assert.equal(byId(h, "doc-fld-code-pane").hidden, true);
  assert.equal(byId(h, "btn-doc-fld-codes").textContent.trim(), "필드 코드(O)");

  // Verify MERGEFORMAT behavior during updateFields.
  h.userClick(byId(h, "btn-doc-fld-ok"));
  await flushAsyncTurns(8);
  const field = h.editor.querySelector("[data-eo-field-code]");
  assert.ok(field);
  field.setAttribute("style", "color: red");
  h.host.__CONSORSOFFICE_DOC_WORD_FIELDS__.updateFields(h.editor);
  assert.equal(field.getAttribute("style"), null, "without MERGEFORMAT, inline style is cleared on update");

  field.dataset.eoFieldCode = "REF 대상 \\h \\p \\* MERGEFORMAT";
  field.setAttribute("style", "color: blue");
  h.host.__CONSORSOFFICE_DOC_WORD_FIELDS__.updateFields(h.editor);
  assert.equal(field.getAttribute("style"), "color: blue", "with MERGEFORMAT, inline style is preserved on update");
});

test("PD-1004 policy, docs, vacant numbers and weights are registered cleanly", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-1004: /m);
  assert.match(policy, /- \*\*Decision \(`PD-1004`\)\*\*/);
  for (let n = 967; n <= 1003; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(policy);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1004), false, "PD-1004 is used");
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.equal(weights["test-webui-modal-doc-14-rework-pd1004.mjs"], 1);
  assert.match(read("docs/design-system.md"), /PD-1004/);
  assert.match(read("docs/parity/doc.md"), /PD-1004/);
  assert.match(read("docs/office-parity.md"), /- PD-1004\(문서\):/);
});
