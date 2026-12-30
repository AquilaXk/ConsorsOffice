import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 30(PD-951, PD-996 참조 앱 기준 재작업, PD-1000 사용 권한 제외·푸터 취소→확인 통일, PD-1035 MS 한국어 실캡처 문구 반영):
// SHEET 범위 편집 허용 목록(460px, 취소→적용(A)→확인), 새 범위·범위 변경(320px, 3필드·별도 암호 확인, 취소→확인),
// 시트 보호 해제/암호 확인(300px, 취소→확인).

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

test("PD-951/PD-996 targets keep window, title, alignment and label gap tokens without 2px offset", () => {
  for (const [token, value] of [
    ["--sheet-ranges-dialog-width", "460px"],
    ["--sheet-ranges-title-height", "32px"],
    ["--sheet-ranges-padding-x", "20px"],
    ["--sheet-ranges-padding-y", "16px"],
    ["--sheet-ranges-label-height", "16px"],
    ["--sheet-ranges-scroll-height", "140px"],
    ["--sheet-ranges-head-height", "28px"],
    ["--sheet-ranges-col-title", "120px"],
    ["--sheet-ranges-col-gap", "8px"],
    ["--sheet-ranges-row-height", "22px"],
    ["--sheet-ranges-actions-width", "var(--control-width-md)"],
    ["--sheet-ranges-action-gap", "8px"],
    ["--sheet-ranges-section-gap", "12px"],
    ["--sheet-ranges-footer-button-width", "76px"],
    ["--sheet-range-edit-dialog-width", "320px"],
    ["--sheet-range-edit-title-height", "32px"],
    ["--sheet-range-edit-padding-x", "20px"],
    ["--sheet-range-edit-padding-top", "16px"],
    ["--sheet-range-edit-padding-bottom", "16px"],
    ["--sheet-range-edit-label-height", "16px"],
    ["--sheet-range-edit-input-width", "280px"],
    ["--sheet-range-edit-row-gap", "12px"],
    ["--sheet-range-edit-footer-gap-top", "16px"],
    ["--sheet-range-edit-button-width", "80px"],
    ["--sheet-password-dialog-width", "300px"],
    ["--sheet-password-title-height", "32px"],
    ["--sheet-password-padding-x", "20px"],
    ["--sheet-password-padding-top", "16px"],
    ["--sheet-password-padding-bottom", "16px"],
    ["--sheet-password-label-height", "16px"],
    ["--sheet-password-input-width", "260px"],
    ["--sheet-password-footer-gap-top", "16px"],
    ["--sheet-password-button-width", "80px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value.replace(/[().]/g, "\\$&")};`), token);
  }
  assert.match(TOKENS, /--sheet-label-text-top-inset:\s*1px;/);
  assert.doesNotMatch(TOKENS, /--sheet-range-edit-input-padding-x|--sheet-password-input-padding-x|--sheet-range-edit-input-offset|--sheet-password-input-offset/);
  assert.match(TOKENS, /--sheet-ranges-label-gap:\s*var\(--label-control-gap-above\);/);
  assert.match(TOKENS, /--sheet-range-edit-label-gap:\s*var\(--label-control-gap-above\);/);
  assert.match(TOKENS, /--sheet-password-label-gap:\s*var\(--label-control-gap-above\);/);
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog \.sheet-range-edit-row \.dialog-label \{[^}]*padding:\s*var\(--sheet-label-text-top-inset\) 0 0;/);
  assert.match(SHELL_CSS, /#sheet-password-dialog \.sheet-password-body \.dialog-label \{[^}]*padding:\s*var\(--sheet-label-text-top-inset\) 0 0;/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog\s*\{\s*width:\s*min\(var\(--sheet-ranges-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog \.dialog-title\s*\{[^}]*height:\s*var\(--sheet-ranges-title-height\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog #sheet-ranges-list li\s*\{[^}]*height:\s*var\(--sheet-ranges-row-height\)/);
  assert.match(SHELL_CSS, /#sheet-ranges-dialog #sheet-ranges-list li\s*\{[^}]*grid-template-columns:\s*var\(--sheet-ranges-col-title\)/);
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog\s*\{\s*width:\s*min\(var\(--sheet-range-edit-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog \.dialog-title\s*\{[^}]*height:\s*var\(--sheet-range-edit-title-height\)/);
  assert.match(SHELL_CSS, /#sheet-password-dialog\s*\{\s*width:\s*min\(var\(--sheet-password-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-password-dialog \.dialog-title\s*\{[^}]*height:\s*var\(--sheet-password-title-height\)/);
  assert.ok(PROTECT_RANGES.includes('index >= 0 ? "범위 변경" : "새 범위"'));
  assert.ok(PROTECT_UI.includes('askPassword(T_SHEET_OFF, (password)'));
});

test("PD-951/PD-996 target dialogs keep no combo, unit, stepper or icon of their own (PD-778/PD-779 common layer)", () => {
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

test("범위 편집 허용 list dialog uses the reference label, columns, actions, 시트 보호(O)... and 취소→적용(A)→확인", async () => {
  assert.ok(INDEX_HTML.includes('<span id="sheet-ranges-label" class="dialog-label sheet-ranges-label">시트가 보호되어 있을 때 암호로 잠금을 해제한 범위(<span class="dialog-key">R</span>):</span>'));
  const block = /<dialog id="sheet-ranges-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)[0];
  assert.ok(block.includes('<span>제목</span><span>셀 참조</span>'));
  assert.ok(block.includes('aria-labelledby="sheet-ranges-label" tabindex="0"'));
  assert.ok(block.includes('data-accesskey="n">새로 만들기(<span class="dialog-key">N</span>)&#46;&#46;&#46;</button>'));
  assert.ok(block.includes('data-accesskey="m">수정(<span class="dialog-key">M</span>)&#46;&#46;&#46;</button>'));
  assert.ok(block.includes('data-accesskey="o" data-button-width="lg">시트 보호(<span class="dialog-key">O</span>)&#46;&#46;&#46;</button>'));
  assert.ok(block.indexOf("새로 만들기(<span") < block.indexOf("수정(<span") && block.indexOf("수정(<span") < block.indexOf(">삭제(<span"));
  assert.ok(block.indexOf(">취소<") < block.indexOf(">적용(<span") && block.indexOf(">적용(<span") < block.indexOf(">확인<"));
  const h = await openHarness();
  await h.act("range-allow");
  const dlg = byId(h, "sheet-ranges-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-ranges-dialog-title").textContent, "범위 편집 허용");
  assert.equal(dlg.querySelector(".sheet-ranges-label").textContent, "시트가 보호되어 있을 때 암호로 잠금을 해제한 범위(R):");
  assert.deepEqual([...dlg.querySelectorAll(".sheet-ranges-actions .dialog-btn")].map((b) => b.textContent.trim()), ["새로 만들기(N)...", "수정(M)...", "삭제(D)"]);
  assert.equal(byId(h, "btn-sheet-ranges-protect").textContent.trim(), "시트 보호(O)...");
  const footerBtns = [...dlg.querySelectorAll(".dialog-footer .dialog-btn")];
  assert.deepEqual(footerBtns.map((b) => b.textContent.trim()), ["취소", "적용(A)", "확인"]);
  assert.deepEqual(footerBtns.map((b) => b.id), ["btn-sheet-ranges-cancel", "btn-sheet-ranges-apply", "btn-sheet-ranges-ok"]);
  assert.equal(footerBtns[2].classList.contains("dialog-btn-primary"), true);
  assert.equal(byId(h, "sheet-ranges-list").getAttribute("tabindex"), "0");
  dlg.querySelector(".dialog-footer [data-dialog-close]").click();
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("새 범위 and 범위 변경 dialog use 3 fields without 사용 권한(E)... and 취소→확인 order", async () => {
  const editBlock = /<dialog id="sheet-range-edit-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)[0];
  assert.doesNotMatch(editBlock, /btn-sheet-range-edit-permissions|sheet-range-edit-perm-row|사용 권한/);
  assert.doesNotMatch(SHELL_CSS, /btn-sheet-range-edit-permissions|sheet-range-edit-perm-row/);
  assert.ok(editBlock.indexOf(">취소<") < editBlock.indexOf(">확인<"));
  const h = await openHarness();
  await h.act("range-allow");
  await h.click("btn-sheet-ranges-new");
  const dlg = byId(h, "sheet-range-edit-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-range-edit-dialog-title").textContent, "새 범위");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-body .dialog-label")].map((el) => el.textContent.trim()), ["제목(T):", "셀 참조(R):", "범위 암호(P):"]);
  assert.equal(byId(h, "btn-sheet-range-edit-permissions"), null);
  assert.equal(dlg.querySelector(".sheet-range-edit-perm-row"), null);
  const footerBtns = [...dlg.querySelectorAll(".dialog-footer .dialog-btn")];
  assert.deepEqual(footerBtns.map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.deepEqual(footerBtns.map((b) => b.id), ["btn-sheet-range-edit-cancel", "btn-sheet-range-edit-apply"]);
  assert.equal(footerBtns[1].classList.contains("dialog-btn-primary"), true);
  byId(h, "sheet-range-edit-cells").value = "B2:C3";
  await h.click("btn-sheet-range-edit-apply");
  const item = byId(h, "sheet-ranges-list").querySelector("li");
  assert.ok(item);
  assert.equal(item.querySelectorAll("span")[1].textContent, "=$B$2:$C$3");
  h.userClick(item);
  await flushAsyncTurns(4);
  await h.click("btn-sheet-ranges-edit");
  assert.equal(byId(h, "sheet-range-edit-dialog-title").textContent, "범위 변경");
  assert.equal(byId(h, "sheet-range-edit-cells").value, "=$B$2:$C$3");
});

test("시트 보호 해제 password dialog uses the reference title, label and 취소→확인 order without title duplication", async () => {
  const h = await openHarness();
  h.layout.setProtect("Sheet1", { on: true, deny: [], pwd: { kind: "both", hash: "OFFLINE-1-1" } });
  await h.act("sheet-protect");
  const dlg = byId(h, "sheet-password-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-password-dialog-title").textContent, "시트 보호 해제");
  assert.equal(dlg.querySelector(".dialog-label").textContent.trim(), "암호(P):");
  assert.notEqual(byId(h, "sheet-password-dialog-title").textContent.trim(), dlg.querySelector(".dialog-label").textContent.trim().replace(/\([A-Z]\)|:/g, ""));
  assert.equal(byId(h, "sheet-password-input").getAttribute("type"), "password");
  const footerBtns = [...dlg.querySelectorAll(".dialog-footer .dialog-btn")];
  assert.deepEqual(footerBtns.map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.deepEqual(footerBtns.map((b) => b.id), ["btn-sheet-password-cancel", "btn-sheet-password-apply"]);
  assert.equal(footerBtns[1].classList.contains("dialog-btn-primary"), true);
  dlg.querySelector(".dialog-footer [data-dialog-close]").click();
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});
