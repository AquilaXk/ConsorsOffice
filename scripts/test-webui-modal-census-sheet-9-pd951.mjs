import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 30(PD-951, 1:1 재작업): SHEET 범위 편집 허용 목록(창 425×227 = 제목 32+내용 425×195),
// 새 범위·범위 변경(창 290×239 = 제목 32+내용 290×207, 참조 밖 암호 두 행으로 확장 290×379),
// 시트 보호 해제 암호(창 280×156 = 제목 32+내용 280×124).

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");
const PROTECT_UI = UI("sheet-protect-ui.js");
const PROTECT_RANGES = UI("sheet-protect-ranges.js");

const byId = (h, id) => h.document.getElementById(id);

async function openHarness() {
  const h = await createWorkspaceHarness();
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  const act = async (name) => {
    h.userClick(h.document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const click = async (id) => {
    byId(h, id).click();
    await flushAsyncTurns(20);
  };
  return { ...h, act, click, layout: h.host.__CONSORSOFFICE_SHEET_LAYOUT__ };
}

test("PD-951 targets keep the reference window, title, content and control frames in tokens and shell rules", () => {
  for (const [token, value] of [
    ["--sheet-ranges-dialog-width", "425px"],
    ["--sheet-ranges-dialog-height", "227px"],
    ["--sheet-ranges-title-height", "32px"],
    ["--sheet-ranges-content-height", "195px"],
    ["--sheet-ranges-label-left", "18px"],
    ["--sheet-ranges-label-top", "22px"],
    ["--sheet-ranges-label-width", "389px"],
    ["--sheet-ranges-label-height", "17px"],
    ["--sheet-ranges-scroll-left", "20px"],
    ["--sheet-ranges-scroll-top", "47px"],
    ["--sheet-ranges-scroll-width", "237px"],
    ["--sheet-ranges-scroll-height", "84px"],
    ["--sheet-ranges-head-height", "28px"],
    ["--sheet-ranges-list-height", "54px"],
    ["--sheet-ranges-col-title", "116px"],
    ["--sheet-ranges-col-gap", "3px"],
    ["--sheet-ranges-row-height", "17px"],
    ["--sheet-ranges-actions-left", "265px"],
    ["--sheet-ranges-actions-top", "47px"],
    ["--sheet-ranges-actions-width", "140px"],
    ["--sheet-ranges-action-gap", "12px"],
    ["--sheet-ranges-rule-left", "12px"],
    ["--sheet-ranges-rule-top", "137px"],
    ["--sheet-ranges-rule-width", "401px"],
    ["--sheet-ranges-rule-height", "5px"],
    ["--sheet-ranges-rule-line-top", "1.5px"],
    ["--sheet-ranges-rule-line-height", "1px"],
    ["--sheet-ranges-footer-top", "151px"],
    ["--sheet-ranges-footer-padding-right", "20px"],
    ["--sheet-ranges-button-gap", "12px"],
    ["--sheet-ranges-cancel-width", "69px"],
    ["--sheet-ranges-ok-width", "68px"],
    ["--sheet-range-edit-dialog-width", "290px"],
    ["--sheet-range-edit-dialog-height", "239px"],
    ["--sheet-range-edit-title-height", "32px"],
    ["--sheet-range-edit-content-height", "207px"],
    ["--sheet-range-edit-extended-content-height", "347px"],
    ["--sheet-range-edit-extended-height", "379px"],
    ["--sheet-range-edit-padding-top", "20px"],
    ["--sheet-range-edit-padding-left", "18px"],
    ["--sheet-range-edit-label-width", "254px"],
    ["--sheet-range-edit-label-height", "16px"],
    ["--sheet-range-edit-input-width", "250px"],
    ["--sheet-range-edit-input-height", "24px"],
    ["--sheet-range-edit-input-offset", "2px"],
    ["--sheet-range-edit-row-gap", "20px"],
    ["--sheet-range-edit-footer-gap-top", "33px"],
    ["--sheet-range-edit-padding-right", "10px"],
    ["--sheet-range-edit-padding-bottom", "10px"],
    ["--sheet-range-edit-footer-padding-left", "70px"],
    ["--sheet-range-edit-button-gap", "10px"],
    ["--sheet-range-edit-button-width", "100px"],
    ["--sheet-range-edit-button-height", "24px"],
    ["--sheet-password-dialog-width", "280px"],
    ["--sheet-password-dialog-height", "156px"],
    ["--sheet-password-title-height", "32px"],
    ["--sheet-password-content-height", "124px"],
    ["--sheet-password-padding-top", "20px"],
    ["--sheet-password-padding-left", "18px"],
    ["--sheet-password-label-width", "244px"],
    ["--sheet-password-label-height", "16px"],
    ["--sheet-password-input-width", "240px"],
    ["--sheet-password-input-height", "24px"],
    ["--sheet-password-input-offset", "2px"],
    ["--sheet-password-footer-gap-top", "20px"],
    ["--sheet-password-footer-padding-left", "60px"],
    ["--sheet-password-footer-padding-right", "10px"],
    ["--sheet-password-footer-padding-bottom", "10px"],
    ["--sheet-password-button-gap", "10px"],
    ["--sheet-password-button-width", "100px"],
    ["--sheet-password-button-height", "24px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value.replace(/[.]/g, "\\.")};`), token);
  }
  assert.match(TOKENS, /--sheet-label-text-top-inset:\s*1px;/);
  assert.doesNotMatch(TOKENS, /--sheet-range-edit-input-padding-x|--sheet-password-input-padding-x/);
  assert.match(TOKENS, /--sheet-range-edit-label-gap:\s*var\(--label-control-gap-above\);/);
  assert.match(TOKENS, /--sheet-password-label-gap:\s*var\(--label-control-gap-above\);/);
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog \.sheet-range-edit-row \.dialog-label \{[^}]*padding:\s*var\(--sheet-label-text-top-inset\) 0 0;/);
  assert.match(SHELL_CSS, /#sheet-password-dialog \.sheet-password-body \.dialog-label \{[^}]*padding:\s*var\(--sheet-label-text-top-inset\) 0 0;/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog\s*\{\s*width:\s*min\(var\(--sheet-ranges-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog \.dialog-wrap\s*\{[^}]*height:\s*var\(--sheet-ranges-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog \.dialog-title\s*\{[^}]*height:\s*var\(--sheet-ranges-title-height\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog \.sheet-ranges-body\s*\{[^}]*top:\s*var\(--sheet-ranges-title-height\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog #sheet-ranges-list li\s*\{[^}]*height:\s*var\(--sheet-ranges-row-height\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog #sheet-ranges-list li\s*\{[^}]*grid-template-columns:\s*var\(--sheet-ranges-col-title\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog \.sheet-ranges-rule::before\s*\{[^}]*top:\s*var\(--sheet-ranges-rule-line-top\)/);
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog\s*\{\s*width:\s*min\(var\(--sheet-range-edit-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog \.dialog-wrap\s*\{[^}]*min-height:\s*var\(--sheet-range-edit-extended-height\)/);
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog \.dialog-title\s*\{[^}]*height:\s*var\(--sheet-range-edit-title-height\)/);
  assert.match(SHELL_CSS, /#sheet-password-dialog\s*\{\s*width:\s*min\(var\(--sheet-password-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-password-dialog \.dialog-wrap\s*\{[^}]*min-height:\s*var\(--sheet-password-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-password-dialog \.dialog-title\s*\{[^}]*height:\s*var\(--sheet-password-title-height\)/);
  assert.ok(PROTECT_RANGES.includes('index >= 0 ? "범위 변경" : "새 범위"'));
  assert.ok(PROTECT_UI.includes('askPassword(T_SHEET_OFF, (password)'));
});

test("PD-951 target dialogs keep no combo, unit, stepper or icon of their own (PD-778/PD-779 common layer)", () => {
  for (const id of ["sheet-ranges-dialog", "sheet-range-edit-dialog", "sheet-password-dialog"]) {
    const block = new RegExp(`<dialog id="${id}"[\\s\\S]*?</dialog>`).exec(INDEX_HTML)?.[0];
    assert.ok(block, id);
    assert.doesNotMatch(block, /<select\b|class="[^"]*custom-select|class="[^"]*eo-stepper|class="[^"]*dialog-unit|type="number"|<svg\b|eo-chevron/i, id);
  }
  const targets = ["#sheet-ranges-dialog", "#sheet-range-edit-dialog", "#sheet-password-dialog"];
  for (const line of SHELL_CSS.split("\n").filter((l) => targets.some((t) => l.startsWith(t)))) {
    assert.doesNotMatch(line, /chevron|stepper|dialog-unit/i, line.slice(0, 80));
  }
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog \.sheet-range-edit-row \.dialog-label \{[^}]*text-align:\s*left;/);
});

test("범위 편집 허용 list dialog uses the reference label, columns, actions and 취소→확인 order", async () => {
  assert.ok(INDEX_HTML.includes('<span id="sheet-ranges-label" class="dialog-label sheet-ranges-label">시트가 보호되어 있을 때 잠금을 해제한 범위:</span>'));
  const block = /<dialog id="sheet-ranges-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)[0];
  assert.ok(block.includes('<span>제목</span><span>셀 참조</span>'));
  assert.ok(block.includes('aria-labelledby="sheet-ranges-label" tabindex="0"'));
  assert.ok(block.includes('>새로 만들기&#46;&#46;&#46;</button>'));
  assert.ok(block.includes('>수정&#46;&#46;&#46;</button>'));
  assert.ok(block.indexOf("새로 만들기&#46;") < block.indexOf("수정&#46;") && block.indexOf("수정&#46;") < block.indexOf(">삭제<"));
  assert.ok(block.indexOf(">취소<") < block.indexOf(">확인<"));
  assert.ok(block.includes('id="btn-sheet-ranges-ok" type="button" class="dialog-btn dialog-btn-primary" data-dialog-close>확인</button>'));
  const h = await openHarness();
  await h.act("range-allow");
  const dlg = byId(h, "sheet-ranges-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-ranges-dialog-title").textContent, "범위 편집 허용");
  assert.equal(dlg.querySelector(".sheet-ranges-label").textContent, "시트가 보호되어 있을 때 잠금을 해제한 범위:");
  assert.deepEqual([...dlg.querySelectorAll(".sheet-ranges-actions .dialog-btn")].map((b) => b.textContent.trim()), ["새로 만들기...", "수정...", "삭제"]);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.equal(byId(h, "sheet-ranges-list").getAttribute("tabindex"), "0");
  dlg.querySelector(".dialog-footer [data-dialog-close]").click();
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("새 범위 and 범위 변경 dialog use the reference title, labels and 취소→확인 order", async () => {
  const h = await openHarness();
  await h.act("range-allow");
  await h.click("btn-sheet-ranges-new");
  const dlg = byId(h, "sheet-range-edit-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-range-edit-dialog-title").textContent, "새 범위");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-body .dialog-label")].map((el) => el.textContent.trim()), ["제목:", "셀 참조:", "범위 암호:", "암호 확인:"]);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.equal([...dlg.querySelectorAll(".dialog-footer .dialog-btn")][1].id, "btn-sheet-range-edit-apply");
  byId(h, "sheet-range-edit-cells").value = "B2:C3";
  await h.click("btn-sheet-range-edit-apply");
  const item = byId(h, "sheet-ranges-list").querySelector("li");
  assert.ok(item);
  h.userClick(item);
  await flushAsyncTurns(4);
  await h.click("btn-sheet-ranges-edit");
  assert.equal(byId(h, "sheet-range-edit-dialog-title").textContent, "범위 변경");
});

test("시트 보호 해제 password dialog uses the reference title, label and 취소→확인 order", async () => {
  const h = await openHarness();
  h.layout.setProtect("Sheet1", { on: true, deny: [], pwd: { kind: "both", hash: "OFFLINE-1-1" } });
  await h.act("sheet-protect");
  const dlg = byId(h, "sheet-password-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-password-dialog-title").textContent, "시트 보호 해제");
  assert.equal(dlg.querySelector(".dialog-label").textContent.trim(), "암호(P):");
  assert.equal(byId(h, "sheet-password-input").getAttribute("type"), "password");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.equal([...dlg.querySelectorAll(".dialog-footer .dialog-btn")][1].id, "btn-sheet-password-apply");
  dlg.querySelector(".dialog-footer [data-dialog-close]").click();
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});
