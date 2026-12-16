import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// PD-098 step 3b: the ribbon, the quick-access toolbar and the side panels are gone; the smart
// assistant, PII scrub, security audit, benchmark and outline live in dialogs under the menus.

const REMOVED_IDS = [
  "ribbon-tabs",
  "ribbon-tool-strip",
  "contextual-tool-badge",
  "btn-ribbon-style",
  "btn-chrome-toggle",
  "qat-save",
  "qat-undo",
  "qat-redo",
  "panel-left",
  "panel-right",
];

const TOOL_DIALOG_MENU = [
  ["smart-diagnose", "smart-dialog", "btn-smart-diagnose"],
  ["scrub-pii", "pii-dialog", "btn-scrub-pii"],
  ["review-verify", "security-dialog", "btn-run-security-audit"],
  ["view-outline", "outline-dialog", null],
];

function clickPaletteTitle(document, userClick, title) {
  userClick(document.getElementById("btn-command-palette"));
  const input = document.getElementById("cmd-search-input");
  input.value = title;
  input.dispatchEvent({ type: "input" });
  const item = Array.from(document.querySelectorAll("#cmd-palette-list .cp-item")).find(
    (li) => li.querySelector(".cp-item-label")?.textContent === title
  );
  assert.ok(item, `${title} is in the command palette`);
  userClick(item);
}

test("the ribbon, quick-access toolbar and side panels no longer exist in the document", async () => {
  const { document } = await createWorkspaceHarness();
  for (const id of REMOVED_IDS) assert.equal(document.getElementById(id), null, id);
  assert.equal(document.querySelector(".ribbon-btn"), null);
  assert.equal(document.querySelector(".qat-btn"), null);
  assert.equal(document.querySelector(".workspace-grid > aside"), null, "no side panel is left");
  for (const id of ["smart-stats", "pii-result-text", "security-status-text", "bench-result-box", "outline-list"]) {
    assert.equal(document.getElementById(id).closest("dialog") !== null, true, `${id} lives in a dialog`);
  }
  assert.equal(document.querySelector('.md-item[data-studio-menu-cmd="view-ribbon"]'), null, "no ribbon collapse item");
});

test("every tool dialog opens from its menu item, reuses the dialog chrome and closes with its buttons", async () => {
  const { document, userClick } = await createWorkspaceHarness();
  for (const [cmd, dialogId] of TOOL_DIALOG_MENU) {
    const dialog = document.getElementById(dialogId);
    assert.ok(dialog, dialogId);
    assert.ok(dialog.querySelector(".dialog-wrap .dialog-title"), `${dialogId} title`);
    assert.ok(dialog.querySelector(".dialog-body"), `${dialogId} body`);
    assert.ok(dialog.querySelector(".dialog-footer"), `${dialogId} footer`);
    assert.equal(dialog.open, false);
    const item = studioItem(document, cmd);
    assert.ok(item, `${cmd} has a menu item`);
    userClick(item);
    assert.equal(dialog.open, true, `${cmd} opens ${dialogId}`);
    userClick(dialog.querySelector(".dialog-footer [data-dialog-close]"));
    assert.equal(dialog.open, false, `${dialogId} closes`);
  }
});

test("menu items run the same actions the side panels ran", async () => {
  const { document, userClick } = await createWorkspaceHarness();
  userClick(studioItem(document, "review-verify"));
  await flushAsyncTurns(12);
  assert.notEqual(document.getElementById("security-status-text").textContent, "압축 컨테이너 및 문서 구조 보호 활성");
  clickPaletteTitle(document, userClick, "문서 엔진 성능 진단");
  await flushAsyncTurns(30);
  assert.notEqual(document.getElementById("bench-result-box").textContent, "[성능 진단] 버튼을 눌러 측정하세요.");
  userClick(studioItem(document, "smart-diagnose"));
  await flushAsyncTurns(12);
  assert.notEqual(document.getElementById("smart-summary-output").textContent, "요약 대기 중");
});

test("the document engine diagnostic is isolated to the command palette and keeps its dialog", async () => {
  const { document, userClick } = await createWorkspaceHarness();
  assert.equal(studioItem(document, "bench-run"), null, "no production menu item");
  assert.equal(document.querySelector('.md-item[data-studio-menu-cmd="bench-run"]'), null);
  clickPaletteTitle(document, userClick, "문서 엔진 성능 진단");
  const dialog = document.getElementById("bench-dialog");
  assert.equal(dialog.open, true);
  assert.ok(dialog.querySelector(".dialog-wrap .dialog-title"));
  userClick(dialog.querySelector(".dialog-footer [data-dialog-close]"));
  assert.equal(dialog.open, false);
});

test("the dialog buttons keep working after the dialog is opened", async () => {
  const { document, userClick } = await createWorkspaceHarness();
  userClick(studioItem(document, "scrub-pii"));
  await flushAsyncTurns(12);
  assert.equal(document.getElementById("pii-dialog").open, true);
  userClick(document.getElementById("btn-scrub-pii"));
  await flushAsyncTurns(12);
  assert.ok(document.getElementById("pii-result-text").textContent.length > 0);
});

test("the outline dialog lists the document headings", async () => {
  const { document, userClick } = await createWorkspaceHarness({ transformHtml: demoHtml });
  userClick(studioItem(document, "view-outline"));
  assert.equal(document.getElementById("outline-dialog").open, true);
  assert.ok(document.getElementById("outline-list").querySelectorAll("li").length > 0);
});
