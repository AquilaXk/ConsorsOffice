import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 14배치(PD-599): 스타일 편집·목차(삽입/업데이트)·필드 삽입 대화상자.

const byId = (h, id) => h.document.getElementById(id);
const click = (h, id) => h.userClick(byId(h, id));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(10);
};
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));

test("PD-599/PD-1004 dialogs carry the measured reference tokens and shell rules", () => {
  for (const [token, value] of [
    ["--modal-doc-title-height", "32px"],
    ["--modal-style-dialog-width", "512px"],
    ["--modal-toc-dialog-width", "500px"],
    ["--modal-toc-update-dialog-width", "434px"],
    ["--modal-toc-label-width", "76px"],
    ["--modal-toc-update-dialog-height", "189px"],
    ["--modal-toc-update-text-top", "25px"],
    ["--modal-toc-update-text-width", "295.5px"],
    ["--modal-toc-update-options-top", "49px"],
    ["--modal-toc-update-options-left", "36px"],
    ["--modal-toc-update-option-width-pages", "142px"],
    ["--modal-toc-update-option-width-all", "119.5px"],
    ["--modal-toc-button-width", "50px"],
    ["--modal-toc-button-gap", "14px"],
    ["--modal-fld-dialog-width", "600px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#doc-style-edit-dialog\s*\{\s*width:\s*min\(var\(--modal-style-dialog-width\)/);
  assert.match(shellCss, /#doc-toc-dialog\s*\{\s*width:\s*min\(var\(--modal-toc-dialog-width\)/);
  assert.match(shellCss, /#doc-toc-update-dialog\s*\{\s*width:\s*min\(var\(--modal-toc-update-dialog-width\)/);
  assert.match(shellCss, /#doc-field-dialog\s*\{\s*width:\s*min\(var\(--modal-fld-dialog-width\)/);
});

test("style edit dialog has 속성/서식 sections, unit-inside steppers, preview and reference titles", async () => {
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
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-section-title"), (el) => el.textContent.trim()), ["속성", "서식"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer > .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);
  assert.equal(byId(h, "btn-doc-st-format").textContent.trim(), "서식(O)");
  for (const id of ["doc-st-size", "doc-st-left", "doc-st-first", "doc-st-before", "doc-st-after", "doc-st-line"]) {
    const input = byId(h, id);
    const stepper = input.closest(".eo-stepper");
    const unit = Array.from(stepper?.children ?? []).find((el) => el.classList.contains("dialog-unit"));
    assert.ok(unit && stepper.querySelector(".eo-stepper-buttons"), `${id} unit and stepper share the box`);
    assert.equal(Array.from(stepper.children).indexOf(unit), Array.from(stepper.children).indexOf(input) + 1, `${id} unit sits right after the value`);
  }
  assert.match(shellCss, /#doc-style-edit-dialog \.dialog-row \.eo-stepper \{ width: var\(--control-width-sm\); max-width: var\(--control-width-full\); \}/);
  assert.doesNotMatch(shellCss, /#doc-style-edit-dialog \.dialog-row \.eo-stepper \{[^}]*\b(?:border|box-shadow|background|mask)\b/);
  assert.doesNotMatch(shellCss, /#doc-style-edit-dialog \.dialog-row \.eo-stepper \.eo-stepper-buttons \{/);
  assert.doesNotMatch(shellCss, /#doc-style-edit-dialog \.eo-stepper:has\(> \.dialog-unit\)/);
  assert.match(shellCss, /#doc-toc-dialog \.dialog-row \{ margin: 0; gap: var\(--label-control-gap\); \}/);
  assert.match(shellCss, /#doc-toc-dialog \.dialog-row \.dialog-label \{[^}]*text-align: right; \}/);
  byId(h, "doc-st-bold").checked = true;
  fire(byId(h, "doc-st-bold"));
  assert.equal(byId(h, "doc-st-preview").style.fontWeight, "700");
  byId(h, "doc-st-name").value = "강조";
  byId(h, "doc-st-size").value = "14";
  click(h, "btn-doc-st-ok");
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);
  assert.ok(h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor).some((s) => s.name === "강조"));
  h.userClick(byId(h, "btn-doc-styles-edit"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-st-title").textContent, "스타일 수정");
  assert.equal(byId(h, "doc-st-name").readOnly, false);
  assert.equal(byId(h, "doc-st-type").disabled, true);
  byId(h, "doc-style-edit-dialog").close();
});

test("TOC insertion dialog and reference 목차 업데이트 option dialog (pages only / entire update)", async () => {
  const h = await createRunHarness([p("본문")]);
  const editor = h.editor;
  for (const [tag, text] of [["h1", "개요"], ["h2", "배경"]]) {
    editor.appendChild(Object.assign(h.document.createElement(tag), { textContent: text }));
  }
  await run(h, "doc-mod-toc");
  const insertDlg = byId(h, "doc-toc-dialog");
  assert.equal(insertDlg.open, true);
  assert.equal(byId(h, "doc-toc-dialog-title").textContent, "목차");
  assert.deepEqual(Array.from(insertDlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);
  click(h, "btn-doc-toc-apply");
  await flushAsyncTurns(10);
  assert.equal(insertDlg.open, false);
  assert.equal(editor.querySelectorAll("nav.eo-doc-toc p[data-eo-toc]").length, 3);

  editor.appendChild(Object.assign(h.document.createElement("h3"), { textContent: "세부" }));
  await run(h, "doc-mod-toc-update");
  const updateDlg = byId(h, "doc-toc-update-dialog");
  assert.equal(updateDlg.open, true);
  assert.equal(byId(h, "doc-toc-update-title").textContent, "목차 업데이트");
  assert.equal(byId(h, "doc-toc-update-text").textContent, "목차를 업데이트합니다. 다음 옵션 중 하나를 선택하세요.");
  assert.deepEqual(Array.from(updateDlg.querySelectorAll('input[name="doc-toc-update-mode"]'), (el) => el.closest("label").textContent.trim()), [
    "페이지 번호만 업데이트",
    "목차 전체 업데이트",
  ]);
  assert.deepEqual(Array.from(updateDlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);
  assert.equal(byId(h, "doc-toc-update-all").checked, true);

  const pageOf = (el) => Array.from(editor.querySelectorAll("h1, h2, h3")).indexOf(el) + 1;
  h.host.__CONSORSOFFICE_DOC_PAGES__ = {
    isActive: () => true,
    layoutNow() {},
    pageCount: () => 3,
    headingPages: () => Array.from(editor.querySelectorAll("h1, h2, h3")).map((el) => ({ el, page: pageOf(el) })),
    pageOf,
  };
  byId(h, "doc-toc-update-pages").checked = true;
  click(h, "btn-doc-toc-update-ok");
  await flushAsyncTurns(10);
  assert.equal(updateDlg.open, false);
  const pageOnlyEntries = Array.from(editor.querySelectorAll("nav.eo-doc-toc p[data-eo-toc]"));
  assert.equal(pageOnlyEntries.length, 3, "page-only update keeps the existing entries");
  assert.deepEqual(pageOnlyEntries.slice(1).map((entry) => entry.dataset.eoTocPage), ["1", "2"]);

  await run(h, "doc-mod-toc-update");
  byId(h, "doc-toc-update-all").checked = true;
  click(h, "btn-doc-toc-update-ok");
  await flushAsyncTurns(10);
  const allEntries = Array.from(editor.querySelectorAll("nav.eo-doc-toc p[data-eo-toc]"));
  assert.equal(allEntries.length, 4, "entire update rebuilds the entries");
  assert.deepEqual(allEntries.slice(1).map((entry) => entry.dataset.eoTocPage), ["1", "2", "3"]);
});

test("field dialog refuses a reference without a bookmark and a host-invalid field code", async () => {
  const h = await createRunHarness([p("가나다")]);
  const doc = h.document;
  h.selection.addRange(rangeOf(h.blocks[0].firstChild, 2, h.blocks[0].firstChild, 2));
  doc.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "insert-field");
  const dlg = byId(h, "doc-field-dialog");
  byId(h, "doc-fld-category").value = "3";
  fire(byId(h, "doc-fld-category"));
  assert.equal(byId(h, "doc-fld-bookmark").value, "");
  assert.equal(byId(h, "doc-fld-code").value, "REF \\h \\* MERGEFORMAT");
  click(h, "btn-doc-fld-ok");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "doc-fld-status").textContent, /책갈피/);
  assert.equal(h.editor.querySelector("[data-eo-field-code]"), null);
  byId(h, "doc-fld-code").value = "PAGEREF _Toc1 \\h";
  click(h, "btn-doc-fld-ok");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "doc-fld-status").textContent, /지원하지 않는 필드/);
  assert.equal(h.editor.querySelector("[data-eo-field-code]"), null);
});

test("field dialog lists categories and names, exposes field properties and inserts the chosen field", async () => {
  const h = await createRunHarness([p("가나다라")]);
  const doc = h.document;
  const text = h.blocks[0].firstChild;
  // A bookmark marker pair so Ref/PageRef have a target.
  const start = doc.createElement("span");
  start.dataset.eoBookmarkStart = "책갈피";
  const end = doc.createElement("span");
  end.dataset.eoBookmarkEnd = "책갈피";
  h.blocks[0].appendChild(start);
  h.blocks[0].appendChild(end);
  h.selection.addRange(rangeOf(text, 2, text, 2));
  doc.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "insert-field");
  const dlg = byId(h, "doc-field-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "doc-fld-title").textContent, "필드");
  assert.deepEqual(Array.from(byId(h, "doc-fld-category").querySelectorAll("option"), (el) => el.textContent), ["(모두)", "날짜 및 시간", "번호 매기기", "참조"]);
  assert.deepEqual(Array.from(byId(h, "doc-fld-names").querySelectorAll("li"), (el) => el.textContent), ["Date", "PageRef", "Ref", "Seq", "Time"]);
  assert.equal(byId(h, "doc-fld-code").value, 'DATE \\@ "yyyy-MM-dd" \\* MERGEFORMAT');
  assert.equal(byId(h, "doc-fld-desc").textContent, "오늘 날짜를 삽입합니다.");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["필드 코드(O)", "취소", "확인"]);

  byId(h, "doc-fld-category").value = "1";
  fire(byId(h, "doc-fld-category"));
  assert.deepEqual(Array.from(byId(h, "doc-fld-names").querySelectorAll("li"), (el) => el.textContent), ["Date", "Time"]);
  byId(h, "doc-fld-names").querySelectorAll("li")[1].click();
  assert.match(byId(h, "doc-fld-code").value, /^TIME \\@ .*\\\* MERGEFORMAT$/);
  assert.equal(byId(h, "doc-fld-desc").textContent, "현재 시간을 삽입합니다.");

  byId(h, "doc-fld-category").value = "2";
  fire(byId(h, "doc-fld-category"));
  assert.deepEqual(Array.from(byId(h, "doc-fld-names").querySelectorAll("li"), (el) => el.textContent), ["Seq"]);
  assert.ok(byId(h, "doc-fld-seq-label"));
  byId(h, "doc-fld-seq-label").value = "그림";
  fire(byId(h, "doc-fld-seq-label"), "input");
  byId(h, "doc-fld-seq-format").value = "ROMAN";
  fire(byId(h, "doc-fld-seq-format"));
  assert.equal(byId(h, "doc-fld-code").value, "SEQ 그림 \\* ROMAN \\* MERGEFORMAT");

  byId(h, "doc-fld-category").value = "3";
  fire(byId(h, "doc-fld-category"));
  assert.deepEqual(Array.from(byId(h, "doc-fld-names").querySelectorAll("li"), (el) => el.textContent), ["Ref", "PageRef"]);
  assert.equal(byId(h, "doc-fld-bookmark").value, "책갈피");
  assert.equal(byId(h, "doc-fld-code").value, "REF 책갈피 \\h \\* MERGEFORMAT");
  byId(h, "doc-fld-names").querySelectorAll("li")[1].click();
  assert.equal(byId(h, "doc-fld-code").value, "PAGEREF 책갈피 \\h \\* MERGEFORMAT");

  byId(h, "doc-fld-code").value = "PAGE";
  click(h, "btn-doc-fld-ok");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "doc-fld-status").textContent, /지원하지 않는 필드/);

  byId(h, "doc-fld-code").value = "REF 1나쁨";
  click(h, "btn-doc-fld-ok");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "doc-fld-status").textContent, /지원하지 않는 필드/);

  byId(h, "doc-fld-category").value = "1";
  fire(byId(h, "doc-fld-category"));
  byId(h, "doc-fld-names").querySelectorAll("li")[0].click();
  click(h, "btn-doc-fld-ok");
  await flushAsyncTurns(8);
  assert.equal(dlg.open, false);
  assert.match(h.document.getElementById("status-command-feedback").textContent, /필드 삽입 완료/);
  const field = h.editor.querySelector("[data-eo-field-code]");
  assert.match(field?.dataset.eoFieldCode || "", /^DATE \\@ /);
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.ok(blocks.some((b) => b.runs?.some((r) => /^DATE /.test(r.fieldCode || ""))));
});
