import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 30(PD-965, PD-996 반영): SHEET 세 대화상자 입력 글자 시작 인셋을 크기 토큰 `--control-inset-sm`
// 하나로 통일하고, 화면별 입력 패딩 토큰을 없앤다. 너비 토큰 sm 88·md 136·lg 200·라벨 열 125px을 정의하고,
// 세 창의 긴 텍스트 입력은 내용 전체 너비 토큰(280px·260px)을 쓴다. 새 범위 창은 PD-996에서 3필드 구조로 정리됐다.

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");

const TOKEN_COUNTS = new Map();
const TOKEN_PX = new Map();
for (const match of TOKENS.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
  const [, tokenName, rawValue] = match;
  TOKEN_COUNTS.set(tokenName, (TOKEN_COUNTS.get(tokenName) ?? 0) + 1);
  if (!TOKEN_PX.has(tokenName)) {
    const pxMatch = /^([\d.]+)px$/.exec(rawValue.trim());
    if (pxMatch) TOKEN_PX.set(tokenName, Number(pxMatch[1]));
  }
}
const countToken = (name) => TOKEN_COUNTS.get(name) ?? 0;
const px = (name) => TOKEN_PX.get(name) ?? Number.NaN;

function extractDialogBlock(html, id) {
  const openTag = `<dialog id="${id}"`;
  const start = html.indexOf(openTag);
  if (start < 0) return "";
  const end = html.indexOf("</dialog>", start);
  return end < 0 ? "" : html.slice(start, end + "</dialog>".length);
}

test("PD-965 defines one size-token inset scale, width tokens and target inputs use it without per-screen input padding", () => {
  assert.equal(countToken("--control-inset-sm"), 1);
  assert.equal(countToken("--control-inset-md"), 1);
  assert.equal(countToken("--control-inset-lg"), 1);
  assert.equal(px("--control-inset-sm"), 10);
  assert.equal(px("--control-inset-md"), 12);
  assert.equal(px("--control-inset-lg"), 16);
  assert.equal(px("--control-width-sm"), 88);
  assert.equal(px("--control-width-md"), 136);
  assert.equal(px("--control-width-lg"), 200);
  assert.equal(px("--dialog-label-col-width"), 125);
  assert.equal(px("--control-height-sm"), 24);
  assert.equal(px("--control-border-width"), 1);
  assert.equal(px("--control-padding-x"), 9);
  assert.equal(px("--control-inset-sm"), px("--control-border-width") + px("--control-padding-x"));
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog \.sheet-range-edit-row \.dialog-text-input \{[^}]*padding: 0 var\(--control-padding-x\) 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  assert.match(SHELL_CSS, /#sheet-password-dialog #sheet-password-input \{[^}]*padding: 0 var\(--control-padding-x\) 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  assert.doesNotMatch(TOKENS, /--sheet-range-edit-input-padding-x|--sheet-password-input-padding-x/);
  assert.doesNotMatch(SHELL_CSS, /sheet-range-edit-input-padding|sheet-password-input-padding/);
});

test("PD-965 target long-text fields use full-width tokens and keep no short, combo, unit or stepper control", () => {
  for (const [dialogToken, inputToken, dialogWidth, fieldWidth] of [
    ["--sheet-range-edit-dialog-width", "--sheet-range-edit-input-width", 320, 280],
    ["--sheet-password-dialog-width", "--sheet-password-input-width", 300, 260],
  ]) {
    assert.equal(px(dialogToken), dialogWidth);
    assert.equal(px(inputToken), fieldWidth);
    assert.equal(px(inputToken), dialogWidth - 40, "long-text field fills the dialog content width minus the 20px side insets");
  }
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog \.sheet-range-edit-row \.dialog-text-input \{[^}]*width: var\(--control-width-full\);/);
  assert.match(SHELL_CSS, /#sheet-password-dialog #sheet-password-input \{[^}]*width: var\(--control-width-full\);/);
  assert.doesNotMatch(SHELL_CSS, /width: var\(--sheet-(?:range-edit|password)-input-width\)/);
  for (const id of ["sheet-ranges-dialog", "sheet-range-edit-dialog", "sheet-password-dialog"]) {
    const block = extractDialogBlock(INDEX_HTML, id);
    assert.ok(block, id);
    assert.doesNotMatch(block, /<select\b|class="[^"]*custom-select|class="[^"]*eo-stepper|class="[^"]*dialog-unit|type="number"|<svg\b|eo-chevron/i, id);
  }
  for (const input of INDEX_HTML.matchAll(/<dialog id="sheet-(?:range-edit|password)-dialog"[\s\S]*?<\/dialog>/g)) {
    for (const tag of input[0].matchAll(/<input\b[^>]*>/g)) {
      assert.match(tag[0], /class="dialog-text-input"/);
      assert.match(tag[0], /type="(?:text|password)"/);
    }
  }
  assert.match(TOKENS, /--sheet-range-edit-label-gap:\s*var\(--label-control-gap-above\);/);
  assert.match(TOKENS, /--sheet-password-label-gap:\s*var\(--label-control-gap-above\);/);
});

test("PD-965/PD-996/PD-1089 target dialogs open with 3 range-edit inputs + 1 password input, zero combos/units/steppers, and exact PD-1089 icons", async () => {
  const h = await createWorkspaceHarness();
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const act = async (name) => {
    h.userClick(h.document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const click = async (id) => {
    h.document.getElementById(id).click();
    await flushAsyncTurns(20);
  };
  await act("range-allow");
  await click("btn-sheet-ranges-new");
  const rangeEdit = h.document.getElementById("sheet-range-edit-dialog");
  assert.equal(rangeEdit.open, true);
  const rangeInputs = [...rangeEdit.querySelectorAll("input")];
  assert.equal(rangeInputs.length, 3);
  assert.ok(rangeInputs.every((el) => el.classList.contains("dialog-text-input")));
  assert.deepEqual(rangeInputs.map((el) => el.getAttribute("type")), ["text", "text", "password"]);
  assert.equal(rangeEdit.querySelectorAll("select, .custom-select, .eo-stepper, .dialog-unit, input[type=number]").length, 0);
  assert.equal(rangeEdit.querySelectorAll("svg.eo-icon").length, 1);
  assert.equal(rangeEdit.querySelectorAll("#btn-sheet-range-edit-refedit svg.eo-icon").length, 1);
  rangeEdit.querySelector(".dialog-footer [data-dialog-close]").click();
  await flushAsyncTurns(2);
  layout.setProtect("Sheet1", { on: true, deny: [], pwd: { kind: "both", hash: "OFFLINE-1-1" } });
  await act("sheet-protect");
  const password = h.document.getElementById("sheet-password-dialog");
  assert.equal(password.open, true);
  const passwordInputs = [...password.querySelectorAll("input")];
  assert.equal(passwordInputs.length, 1);
  assert.equal(passwordInputs[0].getAttribute("type"), "password");
  assert.ok(passwordInputs[0].classList.contains("dialog-text-input"));
  assert.equal(password.querySelectorAll("select, .custom-select, .eo-stepper, .dialog-unit, input[type=number]").length, 0);
  assert.equal(password.querySelectorAll("svg.eo-icon").length, 1);
  assert.equal(password.querySelectorAll("#btn-sheet-password-help svg.eo-icon").length, 1);
  password.querySelector(".dialog-footer [data-dialog-close]").click();
  await flushAsyncTurns(2);
});
