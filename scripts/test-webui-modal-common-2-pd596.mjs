import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 배치 11(PD-596): 포맷별 찾기 창(Word·Sheet·Slide·PDF)을 참조 storyboardc/nib의 창 크기·탭·라벨·단추에 맞춘다.

const byId = (h, id) => h.document.getElementById(id);
const ctrl = (h, key, extra = {}) => h.sandbox.dispatchWindowKeydown({ key, ctrlKey: true, ...extra });
const type = (h, id, value) => {
  const input = byId(h, id);
  input.value = value;
  input.dispatchEvent({ type: "input", target: input });
};
const change = (el) => el.dispatchEvent(new Event("change", { bubbles: true }));
const count = (h) => byId(h, "find-count").textContent || byId(h, "find-status").textContent;
const visibleLabels = (h) => Array.from(h.document.querySelectorAll("#find-dialog .dialog-label")).filter((el) => !el.closest("[hidden]")).map((el) => el.textContent.trim());
const visibleChecks = (h) => Array.from(h.document.querySelectorAll("#find-dialog .find-check")).filter((el) => !el.closest("[hidden]")).map((el) => el.textContent.trim());
const shownButtons = (h) => Array.from(h.document.querySelectorAll("#find-dialog .find-footer .dialog-btn")).filter((el) => !el.hidden && !el.closest("[hidden]")).map((el) => [el.id, el.textContent.trim()]);

const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));
const html = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/index.html", import.meta.url)));

test("PD-596 find layouts keep the reference window sizes and structure tokens", () => {
  for (const [token, value] of [
    ["--modal-find-word-width", "486px"],
    ["--modal-find-word-height", "352px"],
    ["--modal-find-word-input-width", "356.5px"],
    ["--modal-find-sheet-width", "496px"],
    ["--modal-find-sheet-height", "322px"],
    ["--modal-find-sheet-input-width", "330px"],
    ["--modal-find-sheet-select-width", "100px"],
    ["--modal-find-sheet-button-width", "66px"],
    ["--modal-find-sheet-replace-width", "72.5px"],
    ["--modal-find-sheet-replace-all-width", "89.5px"],
    ["--modal-find-slide-width", "540px"],
    ["--modal-find-slide-find-height", "216px"],
    ["--modal-find-slide-replace-height", "280px"],
    ["--modal-find-slide-input-width", "400px"],
    ["--modal-find-slide-button-width", "94px"],
    ["--modal-find-pdf-width", "366px"],
    ["--modal-find-pdf-height", "174px"],
    ["--modal-find-pdf-input-width", "250px"],
    ["--modal-find-pdf-select-width", "140px"],
    ["--modal-find-pdf-button-width", "80px"],
    ["--modal-find-tabs-width", "131.5px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#find-dialog\[data-find-layout="word"\] \.dialog-wrap\s*\{\s*height:\s*var\(--modal-find-word-height\)/);
  assert.match(shellCss, /#find-dialog\[data-find-layout="sheet"\] \.dialog-wrap\s*\{\s*height:\s*var\(--modal-find-sheet-height\)/);
  assert.match(shellCss, /#find-dialog\[data-find-layout="slide"\] \.dialog-wrap\s*\{\s*height:\s*var\(--modal-find-slide-find-height\)/);
  assert.match(shellCss, /#find-dialog\[data-find-layout="pdf"\] \.dialog-wrap\s*\{\s*height:\s*var\(--modal-find-pdf-height\)/);
  assert.match(html, /id="find-tabs"/);
  assert.match(html, /id="find-sheet-lookin"/);
  assert.match(html, /id="find-opt-space"/);
  assert.match(html, /id="find-opt-punct"/);
});

test("Word find/replace has the reference tabs, option labels, direction list and footer buttons", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(8);
  byId(h, "doc-editor").innerHTML = "<p>고양이 고양이과 고양이</p>";
  assert.equal(ctrl(h, "f").defaultPrevented, true);
  const dlg = byId(h, "find-dialog");
  assert.equal(dlg.dataset.findLayout, "word");
  assert.equal(dlg.dataset.findReplacing, "false");
  assert.equal(byId(h, "find-dialog-title").textContent, "찾기");
  assert.equal(byId(h, "find-tabs").hidden, false);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#find-tabs .dialog-tab"), (el) => el.textContent), ["찾기", "바꾸기"]);
  assert.deepEqual(visibleLabels(h), ["찾을 내용:", "검색 옵션", "검색:"]);
  assert.deepEqual(visibleChecks(h), ["대소문자 구분", "단어 단위로", "전자/반자 구분", "공백 문자 무시", "문장 부호 문자 무시"]);
  assert.deepEqual(Array.from(byId(h, "find-direction").querySelectorAll("option"), (o) => o.textContent), ["아래쪽으로", "위쪽으로"]);
  assert.deepEqual(shownButtons(h), [
    ["btn-find-highlight", "모두 강조 표시"], ["btn-find-clear-highlight", "강조 표시 지우기"],
    ["btn-find-next", "다음 찾기"], ["btn-find-cancel", "취소"],
  ]);
  assert.equal(byId(h, "find-replace-row").hidden, true);

  ctrl(h, "h");
  assert.equal(dlg.dataset.findReplacing, "true");
  assert.equal(byId(h, "find-dialog-title").textContent, "찾기 및 바꾸기");
  assert.deepEqual(visibleLabels(h), ["찾을 내용:", "바꿀 내용:", "검색 옵션", "검색:"]);
  assert.equal(byId(h, "find-replace-row").hidden, false);
  assert.deepEqual(shownButtons(h), [
    ["btn-find-replace", "바꾸기"], ["btn-find-replace-all", "모두 바꾸기"],
    ["btn-find-next", "다음 찾기"], ["btn-find-cancel", "취소"],
  ]);
  byId(h, "find-tab-find").click();
  assert.equal(dlg.dataset.findReplacing, "false");
  assert.equal(byId(h, "find-dialog-title").textContent, "찾기");
  assert.equal(byId(h, "find-replace-row").hidden, true);
  dlg.close();
});

test("Word options narrow matches, the direction list steps backwards, and highlight actions report and clear", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(8);
  byId(h, "doc-editor").innerHTML = "<p>고양이 고양이과 고양이</p><p>고 양 이</p><p>고,양,이</p>";
  ctrl(h, "f");
  type(h, "find-query", "고양이");
  assert.equal(count(h), "1 / 3", "default matches the word inside 고양이과 as a substring");
  byId(h, "find-opt-word").checked = true;
  change(byId(h, "find-opt-word"));
  assert.equal(count(h), "1 / 2", "whole word leaves out 고양이과");
  byId(h, "find-opt-word").checked = false;
  change(byId(h, "find-opt-word"));
  byId(h, "find-opt-space").checked = true;
  change(byId(h, "find-opt-space"));
  assert.equal(count(h), "1 / 4", "ignore white-space characters matches 고 양 이");
  byId(h, "find-opt-punct").checked = true;
  change(byId(h, "find-opt-punct"));
  assert.equal(count(h), "1 / 5", "ignore punctuation matches 고,양,이");
  byId(h, "find-opt-space").checked = false;
  change(byId(h, "find-opt-space"));
  byId(h, "find-opt-punct").checked = false;
  change(byId(h, "find-opt-punct"));
  assert.equal(count(h), "1 / 3");

  byId(h, "find-direction").value = "up";
  change(byId(h, "find-direction"));
  byId(h, "btn-find-next").click();
  assert.equal(count(h), "3 / 3", "up direction goes to the previous match and wraps");
  byId(h, "find-direction").value = "down";
  change(byId(h, "find-direction"));

  byId(h, "btn-find-highlight").click();
  assert.match(byId(h, "find-status").textContent, /^3개 항목이 강조 표시되었습니다/);
  byId(h, "btn-find-clear-highlight").click();
  assert.equal(byId(h, "find-status").textContent, "");
  byId(h, "find-dialog").close();
});

test("Sheet find/replace has the reference tabs, three option lists, checkboxes and buttons, and mirrors its options", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(8);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  ctrl(h, "f");
  const dlg = byId(h, "find-dialog");
  assert.equal(dlg.dataset.findLayout, "sheet");
  assert.equal(byId(h, "find-dialog-title").textContent, "찾기 및 바꾸기");
  assert.equal(byId(h, "find-tabs").hidden, false);
  assert.deepEqual(visibleLabels(h), ["찾을 내용:", "찾는 위치:", "검색:", "범위:"]);
  assert.deepEqual(visibleChecks(h), ["대소문자 구분", "전체 셀 내용 일치", "전자/반자 구분"]);
  assert.deepEqual(Array.from(byId(h, "find-sheet-lookin").querySelectorAll("option"), (o) => o.textContent), ["값", "수식"]);
  assert.deepEqual(Array.from(byId(h, "find-sheet-search").querySelectorAll("option"), (o) => o.textContent), ["행", "열"]);
  assert.deepEqual(Array.from(byId(h, "find-sheet-range").querySelectorAll("option"), (o) => o.textContent), ["시트", "통합문서"]);
  assert.equal(byId(h, "find-sheet-search").querySelectorAll("option")[1].disabled, true);
  assert.deepEqual(shownButtons(h), [["btn-find-next", "다음 찾기"], ["btn-find-all", "모두 찾기"], ["btn-find-cancel", "닫기"]]);
  assert.equal(byId(h, "find-replace-row").hidden, true);

  byId(h, "find-sheet-lookin").value = "formulas";
  change(byId(h, "find-sheet-lookin"));
  assert.equal(byId(h, "find-opt-formula").checked, true, "찾는 위치 수식 mirrors the formula search holder");
  byId(h, "find-sheet-range").value = "workbook";
  change(byId(h, "find-sheet-range"));
  assert.equal(byId(h, "find-opt-workbook").checked, true, "범위 통합문서 mirrors the all-sheets holder");
  byId(h, "find-opt-formula").checked = false;
  change(byId(h, "find-opt-formula"));
  assert.equal(byId(h, "find-sheet-lookin").value, "values");

  byId(h, "btn-find-options-toggle").click();
  assert.equal(dlg.classList.contains("find-sheet-collapsed"), true);
  assert.equal(byId(h, "btn-find-options-toggle").textContent, "옵션>>>");
  byId(h, "btn-find-options-toggle").click();
  assert.equal(dlg.classList.contains("find-sheet-collapsed"), false);
  assert.equal(byId(h, "btn-find-options-toggle").textContent, "옵션<<<");

  ctrl(h, "h");
  assert.deepEqual(visibleLabels(h), ["찾을 내용:", "바꿀 내용:", "찾는 위치:", "검색:", "범위:"]);
  assert.deepEqual(shownButtons(h), [
    ["btn-find-replace", "바꾸기"], ["btn-find-replace-all", "모두 바꾸기"],
    ["btn-find-next", "다음 찾기"], ["btn-find-cancel", "닫기"],
  ]);
  byId(h, "find-dialog").close();
});

test("Slide find and replace swap the reference two windows, and PDF uses the find-only window without tabs or checks", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(8);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  ctrl(h, "f");
  const dlg = byId(h, "find-dialog");
  assert.equal(dlg.dataset.findLayout, "slide");
  assert.equal(dlg.dataset.findReplacing, "false");
  assert.equal(byId(h, "find-dialog-title").textContent, "찾기");
  assert.equal(byId(h, "find-tabs").hidden, true);
  assert.deepEqual(visibleLabels(h), ["찾을 내용:"]);
  assert.deepEqual(visibleChecks(h), ["대소문자 구분", "단어 단위로", "전자/반자 구분"]);
  assert.deepEqual(shownButtons(h), [["btn-find-next", "다음 찾기"], ["btn-find-cancel", "닫기"], ["btn-find-switch-replace", "바꾸기"]]);
  byId(h, "btn-find-switch-replace").click();
  assert.equal(dlg.dataset.findReplacing, "true");
  assert.equal(byId(h, "find-dialog-title").textContent, "바꾸기");
  assert.deepEqual(visibleLabels(h), ["찾을 내용:", "바꿀 내용:"]);
  assert.deepEqual(shownButtons(h), [
    ["btn-find-replace", "바꾸기"], ["btn-find-replace-all", "모두 바꾸기"],
    ["btn-find-next", "다음 찾기"], ["btn-find-cancel", "닫기"],
  ]);
  dlg.close();

  switchModule(h.document, "PDF");
  await flushAsyncTurns(6);
  ctrl(h, "f");
  assert.equal(dlg.dataset.findLayout, "pdf");
  assert.equal(byId(h, "find-dialog-title").textContent, "찾기");
  assert.deepEqual(visibleLabels(h), ["찾을 내용:", "검색 옵션", "검색:"]);
  assert.deepEqual(visibleChecks(h), []);
  assert.deepEqual(Array.from(byId(h, "find-direction").querySelectorAll("option"), (o) => o.textContent), ["아래쪽으로", "위쪽으로"]);
  assert.deepEqual(shownButtons(h), [["btn-find-next", "다음 찾기"], ["btn-find-cancel", "취소"]]);
  assert.equal(byId(h, "find-replace-row").hidden, true);
  dlg.close();
});

test("Pages keeps its own copy on the Word window and the BASE/BOARD/HWP fallback keeps the legacy layout", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(8);
  byId(h, "doc-editor").dataset.eoDocFlavor = "pages";
  assert.equal(ctrl(h, "f", { altKey: true }).defaultPrevented, true);
  const dlg = byId(h, "find-dialog");
  assert.equal(dlg.dataset.findLayout, "word");
  assert.equal(byId(h, "find-dialog-title").textContent, "찾기 및 바꾸기");
  assert.equal(byId(h, "find-replace-row").querySelector("label").textContent, "바꿀 내용:");
  assert.equal(byId(h, "btn-find-replace").textContent, "바꾸기");
  assert.equal(byId(h, "btn-find-replace-all").textContent, "모두 바꾸기");
  dlg.close();
  byId(h, "doc-editor").dataset.eoDocFlavor = "";

  switchModule(h.document, "BASE");
  await flushAsyncTurns(6);
  ctrl(h, "f");
  assert.equal(dlg.dataset.findLayout, "legacy");
  assert.equal(byId(h, "find-tabs").hidden, true);
  assert.equal(byId(h, "find-sheet-options").hidden, true);
  dlg.close();

  switchModule(h.document, "HWP");
  await flushAsyncTurns(6);
  ctrl(h, "h");
  assert.equal(dlg.dataset.findLayout, "legacy");
  assert.equal(byId(h, "find-dialog-title").textContent, "찾아 바꾸기");
  dlg.close();
});
