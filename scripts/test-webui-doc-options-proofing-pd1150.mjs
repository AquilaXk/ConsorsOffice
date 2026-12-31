import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-1150: DOC 옵션 ▸ 언어 교정 탭 한국어 실캡처 대조와 자동 고침 옵션 대화상자·맞춤법 검사 옵션 배선.

const DOC_OPTIONS_KEY = "consorsoffice.doc-options";
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const tab = async (h, name) => {
  h.userClick(h.document.querySelector(`#doc-options-dialog [data-opt-tab="${name}"]`));
  await flushAsyncTurns(3);
};
const confirm = async (h) => {
  h.userClick(byId(h, "btn-doc-opt-ok"));
  await flushAsyncTurns(6);
};
const cancel = async (h) => {
  h.userClick(h.document.querySelector("#doc-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
};
const optionsOf = (h, id) =>
  [...byId(h, id).querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
const openProof = async (h) => {
  h.host.__CONSORSOFFICE_COMMAND_REGISTRY__.run("doc.spell-check");
  await flushAsyncTurns(4);
  return byId(h, "doc-proof-dialog");
};
const summaryOf = (dialog) => dialog.querySelector("#doc-proof-summary").textContent;

test("PD-1150 proofing tab matches the Korean capture sections, labels and defaults", async () => {
  const h = await createRunHarness([p("언어 교정 탭 본문")]);
  await run(h, "doc-options");
  await tab(h, "proofing");
  const panel = h.document.querySelector('#doc-options-dialog [data-opt-panel="proofing"]');
  assert.ok(panel && !panel.hidden, "proofing panel is visible");

  const legends = [...panel.querySelectorAll("legend")].map((l) => l.textContent.trim());
  assert.equal(legends.length, 3);
  assert.equal(legends[0], "자동 고침 옵션");
  assert.match(legends[1], /ConsorsOffice 프로그램에서 맞춤법 검사$/, "second section is the ConsorsOffice proofing section");
  assert.equal(legends[2], "DOC에서 맞춤법 검사 및 문법 검사");
  const texts = [...panel.querySelectorAll("label.dialog-checkbox span")].map((s) => s.textContent.trim());
  for (const text of [
    "대문자로 된 단어 건너뛰기(U)",
    "숫자가 있는 단어 건너뛰기(B)",
    "인터넷 주소와 파일 경로 건너뛰기(F)",
    "외국어: 반복되는 단어에 플래그 설정(R)",
    "기본 사전에 있는 단어로만 추천(I)",
    "입력할 때 자동으로 맞춤법 검사(P)",
    "입력할 때 문법 오류 표시(M)",
    "혼동하기 쉬운 단어(N)",
    "편집기에서 문법 및 구체화 확인",
    "문장 길이 표시(L)",
    "현재 문서에서만 맞춤법 오류 숨기기(S)",
  ]) {
    assert.ok(texts.includes(text), `proofing panel keeps label ${text}`);
  }
  assert.equal(byId(h, "btn-doc-opt-ac-open").textContent.trim(), "자동 고침 옵션(A)…");
  assert.equal(byId(h, "btn-doc-opt-custom-dictionary").textContent.trim(), "사용자 지정 사전(C)…");
  assert.equal(byId(h, "btn-doc-opt-custom-dictionary").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-proof-settings").textContent.trim(), "설정(T)…");
  assert.equal(byId(h, "btn-doc-opt-proof-settings").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-proof-check").textContent.trim(), "문서 검사(D)");
  assert.equal(panel.querySelector('label[for="doc-opt-proof-writing-style"]').textContent.trim(), "문장체(W):");
  assert.equal(panel.querySelector('label[for="doc-opt-proof-exception-doc"]').textContent.trim(), "예외 항목(O):");
  assert.deepEqual(optionsOf(h, "doc-opt-proof-writing-style"), [["suggestion", "문법 제안"], ["grammar", "문법만"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-proof-exception-doc"), [["current", "문서 1"]]);

  for (const [id, expected] of [
    ["doc-opt-proof-ignore-uppercase", true],
    ["doc-opt-proof-ignore-numbers", true],
    ["doc-opt-proof-ignore-addresses", true],
    ["doc-opt-proof-flag-repeated", true],
    ["doc-opt-proof-main-wordlist", false],
    ["doc-opt-proof-check-typing", true],
    ["doc-opt-proof-mark-grammar", true],
    ["doc-opt-proof-confused-words", true],
    ["doc-opt-proof-editor-refine", true],
    ["doc-opt-proof-readability", false],
    ["doc-opt-proof-hide-current", false],
  ]) {
    assert.equal(byId(h, id).checked, expected, `${id} default`);
  }
  assert.equal(byId(h, "doc-opt-proof-writing-style").value, "suggestion");
  assert.equal(h.document.querySelectorAll("#doc-options-dialog .dialog-note").length, 0, "proofing tab adds no explanatory prose");
  await cancel(h);
});

test("PD-1150 auto-correct dialog edits replacements, persists on 확인, and restores on 취소", async () => {
  const storage = createMemoryStorage();
  const h = await createRunHarness([p("자동 고침 저장 본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  await run(h, "doc-options");
  await tab(h, "proofing");
  h.userClick(byId(h, "btn-doc-opt-ac-open"));
  await flushAsyncTurns(5);

  const acDialog = byId(h, "doc-opt-autocorrect-dialog");
  assert.equal(acDialog.open, true, "auto-correct dialog opens");
  const acLegends = [...acDialog.querySelectorAll("legend")].map((l) => l.textContent.trim());
  assert.deepEqual(acLegends, ["입력할 때 자동으로 바꾸기"]);
  const acTabs = [...acDialog.querySelectorAll("[data-ac-tab]")].map((t) => t.textContent.trim());
  assert.deepEqual(acTabs, ["자동 고침", "입력할 때 자동 서식"]);
  for (const [id, expected] of [
    ["doc-opt-ac-show-button", true],
    ["doc-opt-ac-two-caps", true],
    ["doc-opt-ac-table-caps", true],
    ["doc-opt-ac-weekdays", true],
    ["doc-opt-ac-capslock", true],
    ["doc-opt-ac-korean-english", true],
    ["doc-opt-ac-list", true],
    ["doc-opt-ac-quotes", false],
  ]) {
    assert.equal(byId(h, id).checked, expected, `${id} default`);
  }
  const list = () => [...byId(h, "doc-opt-ac-replace-list").querySelectorAll(".doc-opt-ac-replace-item")].map((r) => r.textContent);
  assert.equal(list().length, 3, "default replacement list has three entries");
  assert.ok(list()[0].includes("(c)") && list()[0].includes("©"));

  byId(h, "doc-opt-ac-replace-from").value = "teh";
  byId(h, "doc-opt-ac-replace-to").value = "the";
  h.userClick(byId(h, "btn-doc-opt-ac-add"));
  await flushAsyncTurns(2);
  assert.equal(list().length, 4, "add appends a replacement");
  assert.equal(list()[3], "teh  →  the");
  h.userClick(byId(h, "btn-doc-opt-ac-remove"));
  await flushAsyncTurns(2);
  assert.equal(list().length, 3, "remove deletes the selected replacement");
  byId(h, "doc-opt-ac-replace-from").value = "teh";
  byId(h, "doc-opt-ac-replace-to").value = "the";
  h.userClick(byId(h, "btn-doc-opt-ac-add"));
  await flushAsyncTurns(2);
  assert.equal(list().length, 4);

  // Sub-dialog 취소 discards pending replacement edits.
  const closeBtn = [...acDialog.querySelectorAll("[data-dialog-close]")].find((b) => b.textContent.trim() === "취소");
  h.userClick(closeBtn);
  await flushAsyncTurns(4);
  assert.equal(acDialog.open, false);
  assert.equal(opts.autoCorrectReplacements().length, 3, "sub-dialog cancel discards drafts");

  h.userClick(byId(h, "btn-doc-opt-ac-open"));
  await flushAsyncTurns(4);
  assert.equal(list().length, 3, "reopened list restores committed pairs");
  byId(h, "doc-opt-ac-replace-from").value = "teh";
  byId(h, "doc-opt-ac-replace-to").value = "the";
  h.userClick(byId(h, "btn-doc-opt-ac-add"));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-doc-opt-ac-ok"));
  await flushAsyncTurns(4);
  assert.equal(acDialog.open, false, "sub-dialog 확인 closes it");

  byId(h, "doc-opt-proof-ignore-uppercase").checked = false;
  byId(h, "doc-opt-proof-flag-repeated").checked = false;
  byId(h, "doc-opt-proof-readability").checked = true;
  byId(h, "doc-opt-proof-main-wordlist").checked = true;
  byId(h, "doc-opt-proof-writing-style").value = "grammar";
  byId(h, "doc-opt-proof-hide-current").checked = true;
  const closeAc = [...acDialog.querySelectorAll("[data-dialog-close]")].find((b) => b.textContent.trim() === "취소");
  // no-op: sub-dialog is closed; main 확인 persists all drafts.
  assert.ok(closeAc);
  await confirm(h);

  assert.equal(opts.proofIgnoreUppercase(), false);
  assert.equal(opts.proofFlagRepeated(), false);
  assert.equal(opts.proofReadability(), true);
  assert.equal(opts.proofMainWordListOnly(), true);
  assert.equal(opts.proofWritingStyle(), "grammar");
  assert.equal(opts.proofHideCurrentDoc(), true);
  assert.deepEqual(opts.autoCorrectReplacements().slice(3), [{ from: "teh", to: "the" }]);
  const stored = JSON.parse(storage.getItem(DOC_OPTIONS_KEY));
  assert.equal(stored.autoCorrectReplacements.length, 4);
  assert.equal(stored.proofWritingStyle, "grammar");
  assert.equal(stored.proofHideCurrentDoc, true);
  assert.equal(stored.proofIgnoreUppercase, false);

  await run(h, "doc-options");
  await tab(h, "proofing");
  assert.equal(byId(h, "doc-opt-proof-writing-style").value, "grammar");
  assert.equal(byId(h, "doc-opt-proof-hide-current").checked, true);
  assert.equal(byId(h, "doc-opt-proof-ignore-uppercase").checked, false);
  h.userClick(byId(h, "btn-doc-opt-ac-open"));
  await flushAsyncTurns(4);
  assert.ok(list().includes("teh  →  the"), "stored replacement appears after reopen");
  h.userClick(closeAc);
  await flushAsyncTurns(3);
  byId(h, "doc-opt-proof-hide-current").checked = false;
  byId(h, "doc-opt-proof-writing-style").value = "suggestion";
  await cancel(h);
  assert.equal(opts.proofHideCurrentDoc(), true, "main cancel keeps previous value");
  assert.equal(opts.proofWritingStyle(), "grammar", "main cancel keeps previous writing style");
});

test("PD-1150 proofing options control ignore rules, repeated words, and current-document hiding", async () => {
  const h = await createRunHarness([p("123안됩니다")]);
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  assert.equal(opts.proofIgnoreNumbers(), true);
  let dialog = await openProof(h);
  assert.equal(summaryOf(dialog), "문제가 발견되지 않았습니다.", "digit token is skipped by default");
  h.userClick(dialog.querySelector("[data-dialog-close]"));
  await flushAsyncTurns(3);

  await run(h, "doc-options");
  await tab(h, "proofing");
  byId(h, "doc-opt-proof-ignore-numbers").checked = false;
  await confirm(h);
  dialog = await openProof(h);
  assert.equal(summaryOf(dialog), "검사 항목 1개", "disabling number skip exposes the issue");
  h.userClick(dialog.querySelector("#btn-doc-proof-apply"));
  await flushAsyncTurns(5);
  assert.equal(h.editor.textContent, "123안 됩니다");

  await run(h, "doc-options");
  await tab(h, "proofing");
  byId(h, "doc-opt-proof-hide-current").checked = true;
  await confirm(h);
  dialog = await openProof(h);
  assert.equal(summaryOf(dialog), "문제가 발견되지 않았습니다.", "hide-current hides issues for the current document");
  h.userClick(dialog.querySelector("[data-dialog-close]"));
  await flushAsyncTurns(3);

  const h2 = await createRunHarness([p("the the")]);
  const opts2 = h2.host.__CONSORSOFFICE_DOC_OPTIONS__;
  let dialog2 = await openProof(h2);
  assert.equal(summaryOf(dialog2), "검사 항목 1개", "repeated word is flagged by default");
  h2.userClick(dialog2.querySelector("[data-dialog-close]"));
  await flushAsyncTurns(3);
  await run(h2, "doc-options");
  await tab(h2, "proofing");
  byId(h2, "doc-opt-proof-flag-repeated").checked = false;
  await confirm(h2);
  assert.equal(opts2.proofFlagRepeated(), false);
  dialog2 = await openProof(h2);
  assert.equal(summaryOf(dialog2), "문제가 발견되지 않았습니다.", "repeated-word flag can be turned off");
  h2.userClick(dialog2.querySelector("[data-dialog-close]"));
  await flushAsyncTurns(3);
});
