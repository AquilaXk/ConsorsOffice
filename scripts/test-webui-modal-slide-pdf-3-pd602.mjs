import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";

// 모달 전수 매칭 배치 16(PD-602): 문서 암호 열기(380×152·SLIDE/PDF 공통), 선택 창(384×467), 애니메이션 창(367×272).

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");
const RIBBON = UI("ribbon-home-extras.js");

const byId = (h, id) => h.document.getElementById(id);
const slideHarness = async (win) => {
  const h = await createWorkspaceHarness({ search: `?module=SLIDE&win=${win}` });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
};

test("PD-602 dialogs keep the reference window sizes in tokens and shell rules", () => {
  for (const [token, value] of [
    ["--modal-open-pwd-dialog-width", "380px"],
    ["--modal-open-pwd-dialog-height", "152px"],
    ["--modal-open-pwd-button-width", "98px"],
    ["--modal-select-panel-width", "384px"],
    ["--modal-select-panel-height", "467px"],
    ["--modal-select-list-height", "403px"],
    ["--modal-anim-panel-width", "367px"],
    ["--modal-anim-panel-height", "272px"],
    ["--modal-anim-list-height", "228px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(SHELL_CSS, /#office-open-password-dialog\s*\{\s*width:\s*min\(var\(--modal-open-pwd-dialog-width\)/);
  assert.match(SHELL_CSS, /#slide-select-dialog\s*\{\s*width:\s*min\(var\(--modal-select-panel-width\)/);
  assert.match(SHELL_CSS, /#slide-anim-dialog\s*\{\s*width:\s*min\(var\(--modal-anim-panel-width\)/);
});

test("문서 암호 열기 has the reference prompt, insecure mask field and cancel→ok order", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd602-open-pwd" });
  await flushAsyncTurns(10);
  const pending = h.host.__CONSORSOFFICE_OFFICE_PASSWORD__.promptOpenPassword(h.document, "암호가 올바르지 않습니다.");
  await flushAsyncTurns(3);
  const dlg = byId(h, "office-open-password-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "office-open-pwd-title").textContent, "암호");
  const prompt = byId(h, "office-open-pwd-prompt");
  assert.equal(prompt.tagName, "LABEL");
  assert.equal(prompt.textContent.trim(), "암호를 입력하세요");
  assert.equal(prompt.getAttribute("for"), "office-open-pwd-input");
  const input = byId(h, "office-open-pwd-input");
  assert.equal(input.getAttribute("type"), "password");
  assert.equal(input.getAttribute("autocomplete"), "current-password");
  assert.equal(dlg.querySelector(".dialog-label"), null, "the reference has no separate label beside the field");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".open-pwd-footer .dialog-btn"), (b) => b.textContent.trim()), ["취소", "확인"]);
  assert.equal(byId(h, "btn-office-open-pwd-ok").classList.contains("dialog-btn-primary"), true);
  assert.match(byId(h, "office-open-pwd-status").textContent, /올바르지 않습니다/);
  h.userClick(dlg.querySelector(".open-pwd-footer [data-dialog-close]"));
  assert.equal(await pending, null);
  assert.equal(dlg.open, false);
  assert.equal(input.value, "");
});

test("선택 창 has the reference toolbar, list size and keeps visibility, order and rename working", async () => {
  const h = await slideHarness("w-pd602-select");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ kind: "textbox", x: 100, y: 100, w: 300, h: 80, text: "뒤쪽" });
  canvas.addElement({ kind: "shape", shapeType: "rect", x: 160, y: 220, w: 200, h: 100, text: "앞쪽" });
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("select-pane"), true);
  await flushAsyncTurns(3);
  const dlg = byId(h, "slide-select-dialog");
  assert.equal(dlg.open, true);
  const toolbar = dlg.querySelector(".slide-select-toolbar");
  const toolbarButtons = Array.from(toolbar.querySelectorAll("button:not([hidden])"), (b) => b.getAttribute("aria-label") || b.textContent.trim());
  assert.deepEqual(toolbarButtons, ["모두 보기", "모두 숨기기", "앞으로", "뒤로"]);
  assert.equal(byId(h, "btn-slide-select-rename").hidden, true, "rename stays in the list by double click");
  assert.equal(dlg.querySelector(".dialog-footer"), null);
  assert.match(SHELL_CSS, /#slide-select-dialog \.dialog-title\s*\{\s*display:\s*none;\s*\}/);
  const list = byId(h, "slide-select-list");
  const rows = () => Array.from(list.children);
  assert.deepEqual(rows().map((r) => r.querySelector(".slide-select-name").textContent), ["도형 2", "텍스트 상자 1"]);
  canvas.setSelectedIds(["el-1"]);
  h.userClick(byId(h, "btn-slide-select-front"));
  assert.deepEqual(canvas.getElements().map((e) => e.id), ["el-2", "el-1"]);
  h.userClick(byId(h, "btn-slide-select-hide-all"));
  assert.deepEqual(canvas.getElements().map((e) => e.hidden), [true, true]);
  h.userClick(byId(h, "btn-slide-select-show-all"));
  assert.deepEqual(canvas.getElements().map((e) => Boolean(e.hidden)), [false, false]);
  const rowEl2 = rows().find((r) => r.dataset.id === "el-2");
  rowEl2.dispatchEvent({ type: "dblclick", target: rowEl2.querySelector(".slide-select-name"), bubbles: true });
  const rename = list.querySelector(".slide-select-edit");
  assert.ok(rename);
  rename.value = "앞 개체";
  rename.dispatchEvent({ type: "keydown", key: "Enter", bubbles: true });
  assert.equal(canvas.getElements().find((e) => e.id === "el-2").name, "앞 개체");
  assert.equal(byId(h, "slide-select-status").classList.contains("visually-hidden"), true);
});

test("애니메이션 창 carries the reference panel toolbar and keeps options mode and compatibility handlers", async () => {
  const h = await slideHarness("w-pd602-anim");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const el = canvas.addElement({ kind: "textbox", x: 100, y: 100, w: 300, h: 80, text: "글상자" });
  canvas.setSelectedIds([el.id]);
  for (const act of ["anim:entrance:fade", "anim:exit:fade"]) assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act), true);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("anim-pane"), true);
  await flushAsyncTurns(3);
  const dlg = byId(h, "slide-anim-dialog");
  assert.equal(dlg.open, true);
  assert.equal(dlg.dataset.animMode, "panel");
  assert.equal(byId(h, "slide-anim-dialog-title").textContent, "애니메이션 창");
  const toolbar = dlg.querySelector(".slide-anim-toolbar");
  const toolbarButtons = Array.from(toolbar.querySelectorAll("button"), (b) => b.getAttribute("aria-label") || b.textContent.trim());
  assert.deepEqual(toolbarButtons, ["재생", "삭제", "아래로", "위로"]);
  assert.match(SHELL_CSS, /#slide-anim-dialog\[data-anim-mode="panel"\] \.dialog-title/);
  assert.match(SHELL_CSS, /#slide-anim-dialog\[data-anim-mode="panel"\] \.slide-anim-details\s*\{\s*display:\s*none;\s*\}/);
  assert.equal(byId(h, "btn-slide-anim-play").disabled, false);
  const original = h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__;
  let played = 0;
  h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__ = (act) => { if (act === "anim-preview") { played += 1; return true; } return original(act); };
  h.userClick(byId(h, "btn-slide-anim-play"));
  h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__ = original;
  assert.equal(played, 1);
  assert.deepEqual(Array.from(byId(h, "slide-anim-list").children, (li) => li.dataset.index), ["0", "1"]);
  byId(h, "slide-anim-list").children[0].click();
  h.userClick(byId(h, "btn-slide-anim-down"));
  assert.deepEqual(Array.from(byId(h, "slide-anim-list").children, (li) => li.textContent.slice(0, 2)), ["1.", "2."]);
  h.userClick(byId(h, "btn-slide-anim-remove"));
  assert.equal(byId(h, "slide-anim-list").children.length, 1);

  assert.equal(INDEX_HTML.includes('data-slide-act="anim-options"'), true);
  assert.match(RIBBON, /data-slide-act="anim-options"/);
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  const animTab = h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="animation"]');
  assert.ok(animTab);
  h.userClick(animTab);
  await flushAsyncTurns(4);
  const optionsButton = h.document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="효과 옵션"]');
  assert.ok(optionsButton);
  h.userClick(optionsButton);
  await flushAsyncTurns(3);
  assert.equal(dlg.open, true);
  assert.equal(dlg.dataset.animMode, "options");
  assert.equal(byId(h, "slide-anim-dialog-title").textContent, "효과 옵션");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (b) => b.textContent.trim()), ["취소", "확인"]);
  assert.ok(byId(h, "slide-anim-effect"));
});
