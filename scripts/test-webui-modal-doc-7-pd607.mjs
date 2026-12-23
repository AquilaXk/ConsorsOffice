import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 배치 20(PD-607): 양식 컨트롤·번역·편지 병합 대화상자를 참조 구조·치수·문구에 맞춘다.

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));

test("the three dialogs carry the reference size tokens and dialog rules", () => {
  for (const [token, value] of [
    ["--modal-form-dialog-width", "420px"],
    ["--modal-form-label-width", "76px"],
    ["--modal-form-field-width", "280px"],
    ["--modal-tr-dialog-width", "480px"],
    ["--modal-tr-dialog-height", "272px"],
    ["--modal-tr-target-width", "140px"],
    ["--modal-tr-area-min-height", "84px"],
    ["--modal-mm-dialog-width", "480px"],
    ["--modal-mm-key-width", "136px"],
    ["--modal-mm-rows-height", "116px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#doc-form-dialog\s*\{\s*width:\s*min\(var\(--modal-form-dialog-width\)/);
  assert.match(shellCss, /#doc-translate-dialog\s*\{\s*width:\s*min\(var\(--modal-tr-dialog-width\)/);
  assert.match(shellCss, /#doc-mailmerge-dialog\s*\{\s*width:\s*min\(var\(--modal-mm-dialog-width\)/);
});

test("양식 컨트롤 uses type tabs, a hidden compatibility select, and 취소→확인 footer", async () => {
  const h = await createRunHarness([p("본문")]);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-form-control"), true);
  await flushAsyncTurns(5);
  assert.equal(byId(h, "doc-form-dialog").open, true);
  assert.deepEqual(
    Array.from(h.document.querySelectorAll("#doc-form-dialog .dialog-tabs .dialog-tab"), (el) => el.textContent.trim()),
    ["확인란", "드롭다운 목록", "텍스트 입력"],
  );
  assert.deepEqual(
    Array.from(h.document.querySelectorAll("#doc-form-dialog .dialog-footer .dialog-btn"), (el) => el.textContent.trim()),
    ["삭제", "취소", "확인"],
  );
  assert.equal(byId(h, "doc-form-pane-checkbox").hidden, false);
  assert.equal(byId(h, "doc-form-pane-dropdown").hidden, true);
  assert.equal(byId(h, "doc-form-kind").value, "checkbox");

  h.userClick(byId(h, "doc-form-tab-dropdown"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-form-kind").value, "dropdown");
  assert.equal(byId(h, "doc-form-pane-checkbox").hidden, true);
  assert.equal(byId(h, "doc-form-pane-dropdown").hidden, false);
  assert.equal(byId(h, "doc-form-tab-dropdown").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "doc-form-tab-dropdown").classList.contains("active"), true);
  assert.equal(h.document.querySelector('#doc-form-dialog label[for="doc-form-options"]').textContent, "목록 항목:");

  byId(h, "doc-form-name").value = "선택";
  byId(h, "doc-form-options").value = "1안, 2안";
  h.userClick(byId(h, "btn-doc-form-ok"));
  await flushAsyncTurns(5);
  assert.equal(byId(h, "doc-form-dialog").open, false);
  const dd = h.editor.querySelector('.eo-form-ctrl[data-eo-form="dropdown"]');
  assert.ok(dd);
  assert.equal(dd.dataset.eoFormName, "선택");

  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-form-control"), true);
  await flushAsyncTurns(5);
  assert.equal(byId(h, "doc-form-kind").value, "checkbox");
  assert.equal(byId(h, "doc-form-pane-checkbox").hidden, false);
  assert.equal(byId(h, "doc-form-tab-checkbox").classList.contains("active"), true);
  h.userClick(byId(h, "doc-form-dialog").querySelector('.dialog-footer [data-dialog-close]'));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-form-dialog").open, false);
});

test("번역 uses the 480×272 layout, labelled text areas and 취소→확인 footer", async () => {
  const h = await createRunHarness([p("안녕하세요")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 2));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(6);
  assert.equal(h.host.__CONSORSOFFICE_COMMAND_REGISTRY__.run("doc.translate"), true);
  await flushAsyncTurns(5);
  const dialog = byId(h, "doc-translate-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-translate-title").textContent, "번역");
  assert.equal(byId(h, "doc-translate-source").value, "안녕", "selected text is copied, not a range object");
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".dialog-label"), (el) => el.textContent.trim()),
    ["대상 언어:", "원문:", "번역 결과:"],
  );
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()),
    ["취소", "확인"],
  );
  assert.equal(byId(h, "doc-translate-source").tagName, "TEXTAREA");
  assert.equal(byId(h, "doc-translate-result").tagName, "TEXTAREA");
  assert.equal(byId(h, "doc-translate-result").readOnly, true);

  byId(h, "doc-translate-source").value = "안녕하세요";
  fire(byId(h, "doc-translate-source"), "input");
  assert.equal(byId(h, "doc-translate-result").value, "Hello");
  byId(h, "doc-translate-target").value = "ja";
  fire(byId(h, "doc-translate-target"));
  assert.equal(byId(h, "doc-translate-result").value, "こんにちは");
  h.userClick(dialog.querySelector('.dialog-footer [data-dialog-close]'));
  await flushAsyncTurns(3);
  assert.equal(dialog.open, false);
});

test("편지 병합 uses the reference section order and 취소→병합 footer", async () => {
  const h = await createRunHarness([p("수신: {{성명}}")]);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:mailmerge"), true);
  await flushAsyncTurns(5);
  const dialog = byId(h, "doc-mailmerge-dialog");
  assert.equal(dialog.open, true);
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".dialog-section-title"), (el) => el.textContent.trim()),
    ["데이터 원본", "받는 사람", "필드 작성 및 삽입", "결과 미리 보기"],
  );
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".doc-mm-cols span"), (el) => el.textContent.trim()),
    ["필드 이름", "필드 값"],
  );
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()),
    ["전체 병합", "취소", "병합"],
  );
  assert.equal(byId(h, "btn-doc-mailmerge-apply").classList.contains("dialog-btn-primary"), true);
  assert.equal(byId(h, "doc-mailmerge-nav").hidden, true);
  assert.equal(byId(h, "btn-doc-mailmerge-all").hidden, true);
  assert.equal(dialog.querySelector("#doc-mailmerge-rows .doc-mailmerge-row") !== null, true);
  h.userClick(dialog.querySelector('.dialog-footer [data-dialog-close]'));
  await flushAsyncTurns(3);
  assert.equal(dialog.open, false);
});
