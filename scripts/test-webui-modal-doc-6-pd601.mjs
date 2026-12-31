import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 배치 15(PD-601, PD-934·PD-1092·PD-967·PD-995·PD-999 재작업): 단·문서 보호·열기 암호 대화상자를 참조 대화상자의 구조·치수·너비 규격·동작에 맞춘다.

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const visibleFooter = (h, id) => Array.from(h.document.querySelectorAll(`#${id} .dialog-footer .dialog-btn`), (el) => el.textContent.trim());
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));
const toolbarCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/toolbar.css", import.meta.url)));

test("단·문서 보호·열기 암호 dialogs carry the reference width and coordinate tokens", () => {
  for (const [token, value] of [
    ["--modal-doc-title-height", "32px"],
    ["--modal-col-dialog-width", "478px"],
    ["--modal-col-left-col-width", "266px"],
    ["--modal-col-preset-width", "38px"],
    ["--modal-col-preset-height", "40px"],
    ["--modal-col-preset-select-inset", "3px"],
    ["--modal-col-preset-select-border", "2px"],
    ["--modal-col-preset-page", "var\\(--color-border-dark\\)"],
    ["--modal-col-preset-line", "var\\(--color-text\\)"],
    ["--modal-col-label-width", "63px"],
    ["--modal-col-count-field-width", "var\\(--control-width-sm\\)"],
    ["--label-control-gap", "var\\(--dialog-gap\\)"],
    ["--modal-col-ws-num-width", "52px"],
    ["--modal-col-preview-width", "110px"],
    ["--modal-col-preview-height", "132px"],
    ["--modal-col-apply-field-width", "var\\(--control-width-md\\)"],
    ["--modal-col-button-width", "72px"],    ["--modal-pwd-dialog-width", "380px"],
    ["--modal-pwd-dialog-height", "240px"],
    ["--modal-pwd-content-height", "208px"],
    ["--modal-pwd-label-width", "115px"],
    ["--modal-pwd-label-gap", "var\\(--label-control-gap\\)"],
    ["--modal-pwd-row-width", "350px"],
    ["--modal-pwd-field-width", "var\\(--control-width-full\\)"],
    ["--modal-pwd-button-width", "var\\(--button-width-md\\)"],
    ["--modal-openpwd-dialog-width", "380px"],
    ["--modal-openpwd-dialog-height", "152px"],
    ["--modal-openpwd-content-height", "120px"],
    ["--modal-openpwd-label-left", "var\\(--modal-openpwd-field-left\\)"],
    ["--modal-openpwd-field-width", "calc\\(var\\(--control-width-full\\) - 2 \\* var\\(--modal-openpwd-field-left\\)\\)"],
    ["--modal-openpwd-button-width", "98px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#doc-columns-dialog\s*\{\s*width:\s*min\(var\(--modal-col-dialog-width\)/);
  assert.match(shellCss, /#office-password-dialog\s*\{\s*width:\s*min\(var\(--modal-pwd-dialog-width\)/);
  assert.match(shellCss, /#office-open-password-dialog\s*\{\s*width:\s*min\(var\(--modal-openpwd-dialog-width\)/);
  assert.match(shellCss, /#doc-col-count-row \.eo-stepper\s*\{[^}]*width:\s*var\(--(?:modal-col-count-field-width|control-width-sm)\);[^}]*height:\s*var\(--control-height-sm\)/);
  for (const id of ["#doc-columns-dialog", "#office-password-dialog", "#office-open-password-dialog"]) {
    assert.match(shellCss, new RegExp(`${id} \\.dialog-title\\s*\\{[^}]*height:\\s*var\\(--modal-doc-title-height\\)`));
  }
  // 공통 층(PD-779·PD-912): 콤보 캐럿과 스테퍼 상자는 화면별 덮개 없이 공통 셀렉터를 그대로 쓴다.
  assert.match(toolbarCss, /\.custom-select-arrow::before\s*\{[^}]*width:\s*var\(--chevron-glyph-sm\);[^}]*mask:\s*var\(--chevron-down-mask\)/);
  assert.doesNotMatch(shellCss, /#doc-columns-dialog \.custom-select-arrow::before/);
  assert.match(shellCss, /\.eo-stepper\.eo-stepper\s*\{[^}]*grid-template-columns:\s*auto auto minmax\(0, 1fr\) var\(--stepper-width\)/);
  assert.match(shellCss, /\.eo-stepper-buttons\s*\{[^}]*background:\s*transparent/);
  for (const m of shellCss.matchAll(/\.eo-stepper-buttons::after\s*\{([^}]*)\}/g)) assert.match(m[1], /content:\s*none/, "the shared stepper divider is disabled");
  assert.doesNotMatch(shellCss, /#doc-col-count-row \.eo-stepper > \.eo-stepper-buttons/);
  assert.match(shellCss, /#office-open-password-dialog \.open-pwd-footer\s*\{[^}]*height:\s*var\(--modal-openpwd-footer-height\)/);
});

test("단 combo keeps one chevron-down and the count stepper stays beside the 93px input with units inside their boxes", async () => {
  const h = await createRunHarness([p("가")]);
  await run(h, "layout-columns");
  const count = byId(h, "doc-col-count");
  const frame = count.closest(".eo-stepper");
  assert.ok(frame, "the count input is wrapped in the stepper box");
  assert.equal(frame.querySelectorAll(".eo-stepper-button").length, 2);
  assert.equal(frame.querySelectorAll(".eo-stepper-button .eo-chevron").length, 2);
  const combo = byId(h, "doc-col-apply-to").closest(".custom-select");
  assert.ok(combo?.querySelector(".custom-select-arrow"), "the apply-to combo keeps its arrow cell");
  for (const id of ["doc-col-gap", "doc-col-w1", "doc-col-w2"]) {
    const input = byId(h, id);
    const box = input.closest(".eo-stepper");
    assert.ok(box, `${id} is wrapped in the stepper box`);
    const children = Array.from(box.children);
    assert.equal(children[0], input, `${id}: input is the first child`);
    assert.equal(children[1]?.classList.contains("dialog-unit"), true, `${id}: unit stays inside the box`);
    assert.equal(children[1].textContent.trim(), "mm");
  }
});

test("단 has the five preset cards, columns stepper, line-between check, width-and-spacing table, equal-width check, preview, apply-to combo, start-new-column check and cancel/confirm footer", async () => {
  const h = await createRunHarness([p("가")]);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-columns-dialog").open, true);
  assert.equal(byId(h, "doc-col-title").textContent, "단");
  assert.deepEqual(
    Array.from(h.document.querySelectorAll("#doc-columns-dialog .doc-col-group > legend"), (el) => el.textContent.trim()),
    ["미리 설정", "너비와 간격", "미리 보기"]
  );
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-columns-dialog .doc-col-preset .icon-radio-text"), (el) => el.textContent.trim()), ["하나", "둘", "셋", "왼쪽", "오른쪽"]);
  const presets = Array.from(h.document.querySelectorAll('input[name="doc-col-preset"]'));
  assert.equal(presets.length, 5);
  assert.equal(byId(h, "doc-col-preset-one").checked, true);
  assert.equal(byId(h, "doc-col-preset-one").closest("label").classList.contains("selected"), true);
  assert.equal(h.document.querySelector('label[for="doc-col-count"]').textContent, "단 개수:");
  assert.equal(byId(h, "doc-col-sep").closest("label").textContent.trim(), "경계선 삽입");
  assert.deepEqual(
    Array.from(byId(h, "doc-col-ws-table").querySelectorAll("th"), (th) => th.textContent.trim()),
    ["단 번호:", "너비:", "간격:"]
  );
  assert.equal(byId(h, "doc-col-equal-width").closest("label").textContent.trim(), "단 너비 동일");
  assert.equal(byId(h, "doc-col-equal-width").checked, true);
  assert.equal(h.document.querySelector("#doc-col-apply-label").textContent, "적용 대상:");
  assert.deepEqual(Array.from(byId(h, "doc-col-apply-to").querySelectorAll("option"), (o) => [o.value, o.textContent]), [
    ["whole", "문서 전체"],
    ["point", "이 지점부터"],
    ["section", "이 구역"],
  ]);
  assert.equal(byId(h, "doc-col-start-new").closest("label").textContent.trim(), "새 단 시작");
  assert.equal(byId(h, "doc-col-start-new").disabled, true);
  assert.equal(h.document.querySelector("#doc-col-preview-label").textContent, "미리 보기");
  assert.equal(h.document.querySelector("#doc-col-preview").getAttribute("role"), "img");
  assert.deepEqual(visibleFooter(h, "doc-columns-dialog"), ["취소", "확인"]);
  const colButtons = Array.from(h.document.querySelectorAll("#doc-columns-dialog .dialog-footer .dialog-btn"));
  assert.ok(colButtons.indexOf(byId(h, "btn-doc-col-cancel")) < colButtons.indexOf(byId(h, "btn-doc-col-ok")));

  byId(h, "doc-col-preset-three").checked = true;
  fire(byId(h, "doc-col-preset-three"));
  assert.equal(byId(h, "doc-col-count").value, "3");
  assert.equal(byId(h, "doc-col-preset-three").closest("label").classList.contains("selected"), true);
  assert.equal(byId(h, "doc-col-preset-one").closest("label").classList.contains("selected"), false);
  assert.equal(byId(h, "doc-col-dims").hidden, false, "three columns keep the legacy width/gap table available to existing flows");
  byId(h, "doc-col-preset-left").checked = true;
  fire(byId(h, "doc-col-preset-left"));
  assert.equal(byId(h, "doc-col-count").value, "2");
  assert.equal(byId(h, "doc-col-narrow").value, "first");
  assert.equal(byId(h, "doc-col-equal-width").checked, false);
  assert.equal(byId(h, "doc-col-w1").value, "50");
  assert.equal(byId(h, "doc-col-w2").value, "100");
  assert.equal(byId(h, "doc-col-ws-width-1").value, "50");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "100");
});

test("단 applies columns and the chosen paper orientation, with the preset cards staying in sync", async () => {
  const h = await createRunHarness([p("가"), p("나")]);
  await run(h, "layout-columns");
  byId(h, "doc-col-count").value = "2";
  fire(byId(h, "doc-col-count"), "input");
  assert.equal(byId(h, "doc-col-preset-two").checked, true);
  byId(h, "doc-col-preset-right").checked = true;
  fire(byId(h, "doc-col-preset-right"));
  assert.equal(byId(h, "doc-col-count").value, "2");
  assert.equal(byId(h, "doc-col-narrow").value, "last");
  byId(h, "doc-col-sep").checked = true;
  fire(byId(h, "doc-col-sep"));
  byId(h, "doc-col-orient-landscape").checked = true;
  fire(byId(h, "doc-col-orient-landscape"));
  h.userClick(byId(h, "btn-doc-col-ok"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-columns-dialog").open, false);
  assert.equal(h.editor.style.columnCount, "2");
  assert.equal(h.editor.dataset.eoColNarrow, "last");
  assert.match(h.editor.style.columnRule, /^1px solid/);
  const setup = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.parse(h.editor.dataset.eoPage);
  assert.ok(setup && setup.width > setup.height, "가로 swaps the page width and length");
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-orient-landscape").checked, true, "reopening shows the page's landscape orientation");
  assert.equal(byId(h, "doc-col-preset-right").checked, true);
  assert.equal(byId(h, "doc-col-sep").checked, true);
});

test("문서 보호 has the reference labels, notice, field order and cancel/confirm footer", async () => {
  const h = await createRunHarness([p("가")]);
  await run(h, "doc-encrypt");
  const dlg = byId(h, "office-password-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "office-pwd-title").textContent, "문서 보호");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-label"), (el) => el.textContent.trim()), ["암호 입력:", "암호 확인:"]);
  assert.match(byId(h, "office-pwd-notice").textContent, /^주의:암호를 잊으면 복구할 수 없습니다\.암호는 대\/소문자를 구분하며, 1024바이트까지 입력 가능합니다\.$/);
  assert.equal(byId(h, "office-pwd-input-row").contains(byId(h, "office-pwd-input")), true);
  assert.equal(byId(h, "office-pwd-confirm-row").contains(byId(h, "office-pwd-confirm")), true);
  assert.equal(byId(h, "btn-office-pwd-clear").hidden, true);
  const buttons = Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn")).filter((b) => !b.hidden);
  assert.deepEqual(buttons.map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.ok(buttons.indexOf(byId(h, "btn-office-pwd-cancel")) < buttons.indexOf(byId(h, "btn-office-pwd-ok")));
});

test("열기 암호 has the reference label, field and cancel/confirm footer and keeps the error status", async () => {
  const h = await createRunHarness([p("가")]);
  const pending = h.host.__CONSORSOFFICE_OFFICE_PASSWORD__.promptOpenPassword(h.document);
  await flushAsyncTurns(8);
  const dlg = byId(h, "office-open-password-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "office-open-pwd-title").textContent, "암호");
  assert.equal(h.document.querySelector("#office-open-pwd-prompt").textContent, "암호를 입력하세요");
  assert.equal(byId(h, "office-open-pwd-input").getAttribute("type"), "password");
  assert.deepEqual(visibleFooter(h, "office-open-password-dialog"), ["취소", "확인"]);
  h.userClick(byId(h, "btn-office-open-pwd-ok"));
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "office-open-pwd-status").textContent, "암호를 입력하세요.");
  h.userClick(byId(h, "btn-office-open-pwd-cancel"));
  assert.equal(dlg.open, false);
  assert.equal(await pending, null);
});
